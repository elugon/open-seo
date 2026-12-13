import {
  client,
  customer,
  searchedScan,
  startedScan,
} from "../../../../../tests/localSeoTestSetup";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReportService } from "@/server/features/reports/services/ReportService";
import { LocalProfileService } from "./LocalProfileService";
import { LocalReportService } from "./localReport";
import { finalizeLocalCheck } from "./localSeoCollection";
import { parseConfig, aggregatePin } from "@/report-widgets/rank-grid-data";

vi.mock("@/server/features/reports/services/ReportService", () => ({
  ReportService: { saveReport: vi.fn() },
}));
beforeEach(() => {
  vi.mocked(ReportService.saveReport).mockResolvedValue({
    reportId: "saved",
    created: true,
    title: "SEO local",
    htmlBytes: 1,
  });
});
async function selection() {
  const { projectId, trackerId, checkId } = await searchedScan();
  await finalizeLocalCheck(projectId, checkId);
  return { projectId, trackerId, checkId, compareCheckId: null };
}

describe("office report", () => {
  it("only exposes shared activity, escapes HTML and keeps the declarative map readable", async () => {
    const input = await selection();
    const keyword = "</script><img src=x onerror=alert(1)>";
    await client.execute({
      sql: "UPDATE local_rank_keywords SET keyword=? WHERE tracker_id=?",
      args: [keyword, input.trackerId],
    });
    for (const shared of [false, true]) {
      await LocalProfileService.addActivity(
        {
          ...input,
          occurredOn: "2020-03-23",
          category: "Fotografías",
          description: shared ? "<b>Fachada</b>" : "Nota interna",
          shared,
        },
        customer.userId,
      );
    }
    const { html } = await LocalReportService.preview(input);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("&lt;b&gt;Fachada&lt;/b&gt;");
    expect(html).not.toContain("Nota interna");
    expect(html).not.toContain(input.trackerId);
    expect(html).not.toContain("<img");
    expect(html).toContain("<svg");
    const config = parseConfig(
      html.split('<script type="application/json">')[1].split("</script>")[0],
    );
    expect(config?.keywords[0].keyword).toBe(keyword);
    expect(config?.coverage).toBe(true);
    expect(config?.keywords[0].points).toHaveLength(9);
    expect(ReportService.saveReport).not.toHaveBeenCalled();
  });

  it("creates independent private snapshots under the authenticated identity", async () => {
    const input = await selection();
    await LocalReportService.create(input, customer);
    await LocalReportService.create(input, customer);
    const [[a], [b]] = vi.mocked(ReportService.saveReport).mock.calls;
    expect(a).toMatchObject({
      projectId: customer.projectId,
      organizationId: customer.organizationId,
      createdByUserId: customer.userId,
    });
    expect(a.title).not.toBe(b.title);
    expect(a.html).toBe(b.html);
    expect(a).not.toHaveProperty("reportId");
    expect(b).not.toHaveProperty("reportId");
  });

  it("rejects a measurement from another project before saving", async () => {
    const input = await selection();
    await expect(
      LocalReportService.create({ ...input, projectId: "project-b" }, customer),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(ReportService.saveReport).not.toHaveBeenCalled();
  });

  it("does not publish an in-progress measurement", async () => {
    const { projectId, trackerId, checkId } = await startedScan();
    await expect(
      LocalReportService.create(
        { projectId, trackerId, checkId, compareCheckId: null },
        customer,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(ReportService.saveReport).not.toHaveBeenCalled();
  });

  it("keeps the historic mean and excludes failed searches from coverage", () => {
    const points = [1, 6, 14, null, null].map((rank, index) => ({
      row: 0,
      col: 0,
      lat: 40,
      lng: -3,
      rank,
      status: index === 4 ? "failed" : "completed",
    }));
    const cfg = parseConfig(
      JSON.stringify({ keywords: [{ keyword: "test", points }] }),
    );
    expect(cfg?.coverage).toBe(false);
    const values = cfg!.keywords[0].points;
    expect(aggregatePin(values, null).label).toBe("7");
    expect(aggregatePin(values, "3").label).toBe("25%");
    expect(aggregatePin(values, "10").label).toBe("50%");
    expect(aggregatePin(values, "20").label).toBe("75%");
  });
});
