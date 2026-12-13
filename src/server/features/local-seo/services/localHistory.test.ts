import {
  mocks,
  client,
  customer,
  business,
  movedCenter,
  changeToMetroArea,
  trackerAndInput,
  startedScan,
  searchedScan,
} from "../../../../../tests/localSeoTestSetup";

import { describe, expect, it } from "vitest";
import { loadLocalSummary } from "./localSummary";
import { LocalProfileService } from "./LocalProfileService";
import {
  collectLocalProfile,
  failLocalProfile,
} from "./localProfileCollection";
import { LocalSeoService } from "./LocalSeoService";
import { LocalScheduleRepository } from "../repositories/LocalScheduleRepository";
import { finalizeLocalCheck, prepareLocalCheck } from "./localSeoCollection";
import { LocalSeoRepository as repo } from "../repositories/LocalSeoRepository";
import { LocalScanStatus } from "@/shared/local-seo";

describe("office summary", () => {
  it("keeps a completed measurement selected while a newer check is queued", async () => {
    mocks.search.mockImplementation(async (searches: unknown[]) =>
      searches.map(() => ({
        status: "fulfilled",
        value: [
          { cid: business.cid, title: business.title, rank_absolute: 1 },
          { cid: "other", title: "Other", rank_absolute: 2 },
          { cid: "fourth", title: "Fourth", rank_absolute: 4 },
        ],
      })),
    );
    const scan = await searchedScan();
    await finalizeLocalCheck(customer.projectId, scan.checkId);
    const input = { projectId: customer.projectId, trackerId: scan.trackerId };
    const { estimate } = await LocalSeoService.getTracker(
      input.projectId,
      input.trackerId,
    );
    const queued = await LocalSeoService.startCheck(
      {
        ...input,
        maxCostCredits: estimate.costCredits,
        requestId: crypto.randomUUID(),
      },
      customer,
    );
    const event = {
      ...input,
      occurredOn: "2020-01-01",
      category: "Fotografías" as const,
      description: "Galería",
      shared: true,
    };
    await LocalProfileService.addActivity(event, customer.userId);
    await LocalProfileService.addActivity(
      { ...event, shared: false, description: "Privado" },
      customer.userId,
    );
    await LocalProfileService.addActivity(
      { ...event, occurredOn: "2099-01-01" },
      customer.userId,
    );
    const summary = await loadLocalSummary(input);
    expect(summary).toMatchObject({
      check: { id: scan.checkId },
      provisional: false,
      summary: { completed: 9, top3: 9 },
      rivals: [{ title: "Other", top3: 9, top3Percent: 100 }],
    });
    expect(summary?.activity).toEqual([
      {
        occurredOn: event.occurredOn,
        category: event.category,
        description: event.description,
      },
    ]);
    expect(
      await loadLocalSummary({ ...input, checkId: queued.id }),
    ).toMatchObject({ provisional: true, comparison: null });
  });
  it("returns only the last ten shared activities through the Madrid start day, even across midnight", async () => {
    const scan = await searchedScan();
    await finalizeLocalCheck(customer.projectId, scan.checkId);
    const input = { projectId: customer.projectId, trackerId: scan.trackerId };
    await client.execute({
      sql: "UPDATE local_rank_checks SET created_at=?, completed_at=? WHERE id=?",
      args: ["2026-01-11T23:59:00Z", "2026-01-12T23:01:00Z", scan.checkId],
    });
    const dates = Array.from(
      { length: 13 },
      (_, i) => "2026-01-" + String(13 - i).padStart(2, "0"),
    );
    for (const occurredOn of dates) {
      await LocalProfileService.addActivity(
        {
          ...input,
          occurredOn,
          category: "Fotografías",
          description: "Galería",
          shared: true,
        },
        customer.userId,
      );
    }
    const summary = await loadLocalSummary(input);
    expect(summary?.activity.map((item) => item.occurredOn)).toEqual(
      dates.slice(1, 11),
    );
  });
  it("rejects check IDs outside the selected office or project", async () => {
    const scan = await startedScan();
    const { input } = await trackerAndInput();
    expect(await loadLocalSummary(input)).toBeNull();
    await expect(
      loadLocalSummary({ ...input, checkId: scan.checkId }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      loadLocalSummary({ projectId: "project-b", trackerId: scan.trackerId }),
    ).rejects.toThrow("NOT_FOUND");
  });
});

describe("local business profile history", () => {
  it("includes the profile once in a multi-keyword approval", async () => {
    const { input } = await trackerAndInput(3, ["books", "coffee"]);
    // 18 mobile searches at 3 credits, one profile at 7.
    expect(input.maxCostCredits).toBe(61);
    await LocalSeoService.startCheck(input, customer);
    expect(mocks.createWorkflow.mock.calls).toMatchObject([
      [{ params: { captureProfile: true } }],
    ]);
  });
  it("keeps a scoped profile snapshot even when a business is absent from rankings", async () => {
    const scan = await startedScan();
    const [plan] = await prepareLocalCheck(customer.projectId, scan.checkId);
    mocks.profile.mockResolvedValue({
      cid: business.cid,
      category: "Bookstore",
      additional_categories: ["Cafe"],
      rating: { value: 4.7, votes_count: 64 },
      rating_distribution: { "5": 59 },
      total_photos: 18,
      work_time: {
        work_hours: {
          timetable: {
            monday: [{ open: { hour: 9 }, close: { hour: 12, minute: 30 } }],
            sunday: [],
          },
        },
      },
    });
    await collectLocalProfile(scan.checkId, plan.tracker, customer);
    const input = { projectId: customer.projectId, trackerId: plan.tracker.id };
    const history = await LocalProfileService.history(input);
    expect(history.items).toMatchObject([
      {
        checkId: scan.checkId,
        status: "completed",
        rating: 4.7,
        reviews: 64,
        category: "Bookstore",
        categories: ["Cafe"],
        fiveStars: 59,
        photos: 18,
        hours: [
          { weekday: 0, opens: "09:00", closes: "12:30" },
          { weekday: 6, opens: null, closes: null },
        ],
      },
    ]);
    expect(
      (await LocalProfileService.latestProfiles(input.projectId)).get(
        input.trackerId,
      ),
    ).toMatchObject({ rating: 4.7, reviews: 64 });
    expect(
      (await LocalProfileService.history({ ...input, projectId: "project-b" }))
        .items,
    ).toEqual([]);
  });
  it("rejects a provider match belonging to a different office", async () => {
    const scan = await startedScan();
    const [plan] = await prepareLocalCheck(customer.projectId, scan.checkId);
    mocks.profile.mockResolvedValue({
      cid: "different",
      title: business.title,
    });
    await collectLocalProfile(scan.checkId, plan.tracker, customer);
    const history = await LocalProfileService.history({
      projectId: customer.projectId,
      trackerId: plan.tracker.id,
    });
    expect(history.items).toMatchObject([
      { status: "not_found", reviews: null },
    ]);
  });
  it("keeps a failed profile separate from a successful ranking scan", async () => {
    const scan = await searchedScan();
    await failLocalProfile(scan.checkId);
    await finalizeLocalCheck(customer.projectId, scan.checkId);
    expect(
      (await LocalSeoService.getScan(customer.projectId, scan.id)).scan.status,
    ).toBe(LocalScanStatus.Completed);
    expect(
      (await LocalProfileService.latestProfiles(customer.projectId)).size,
    ).toBe(0);
  });
});

describe("office activity", () => {
  it("only exposes explicitly shared events and only inside their project and office", async () => {
    const { input } = await trackerAndInput();
    const { projectId, trackerId } = input;
    const event = {
      projectId,
      trackerId,
      occurredOn: "2026-12-11",
      category: "Fotografías" as const,
      description: "Nueva galería",
      shared: false,
    };
    await LocalProfileService.addActivity(event, customer.userId);
    const [internal] = await LocalProfileService.listActivity(
      projectId,
      trackerId,
      false,
    );
    expect(internal.author).toBe("A");
    expect(
      await LocalProfileService.listActivity(projectId, trackerId, true),
    ).toEqual([]);
    const publish = {
      projectId,
      trackerId,
      activityId: internal.id,
      shared: true,
    };
    const other = await trackerAndInput();
    await expect(
      LocalProfileService.shareActivity({
        ...publish,
        trackerId: other.input.trackerId,
      }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      LocalProfileService.shareActivity({ ...publish, projectId: "project-b" }),
    ).rejects.toThrow("NOT_FOUND");
    await LocalProfileService.shareActivity(publish);
    expect(
      await LocalProfileService.listActivity(projectId, trackerId, true),
    ).toMatchObject([{ description: event.description, shared: true }]);
    expect(
      await LocalProfileService.listActivity("project-b", trackerId, true),
    ).toEqual([]);
    await LocalProfileService.shareActivity({ ...publish, shared: false });
    expect(
      await LocalProfileService.listActivity(projectId, trackerId, true),
    ).toEqual([]);
  });
});

describe("multi-office history", () => {
  it("pages checks with identical dates without losing archived terms or old grids", async () => {
    const scan = await searchedScan();
    const { trackerId, projectId } = scan;
    await finalizeLocalCheck(projectId, scan.checkId);
    await LocalSeoService.updateKeywords({
      projectId,
      trackerId,
      keywords: ["coffee"],
    });
    await changeToMetroArea(projectId, trackerId);
    await client.batch(
      Array.from({ length: 25 }, () => ({
        sql: "INSERT INTO local_rank_checks (id,project_id,tracker_id,status,created_at) VALUES (?,?,?,'completed',?)",
        args: [
          crypto.randomUUID(),
          projectId,
          trackerId,
          "2099-01-01T10:00:00.000Z",
        ],
      })),
      "write",
    );
    const first = await LocalSeoService.getTracker(projectId, trackerId);
    if (!first.nextCursor) throw new Error("Missing history cursor");
    const second = await LocalSeoService.getTracker(
      projectId,
      trackerId,
      first.nextCursor,
    );
    expect(
      new Set([...first.checks, ...second.checks].map((check) => check.id))
        .size,
    ).toBe(26);
    expect(second.nextCursor).toBeNull();
    expect(second.archivedKeywords).toMatchObject([{ id: scan.keywordId }]);
    expect(second.scans).toMatchObject([
      {
        id: scan.id,
        config: { gridSize: 3, spacingKm: 2, depth: 20, device: "mobile" },
      },
    ]);
  });
  it("refuses a scan or request id belonging to another office in the same project", async () => {
    const scan = await startedScan();
    const { input } = await trackerAndInput();
    await expect(
      LocalSeoService.getScan(input.projectId, scan.id, input.trackerId),
    ).rejects.toThrow("not found");
    await expect(
      LocalSeoService.startCheck(
        { ...input, requestId: scan.checkId },
        customer,
      ),
    ).rejects.toThrow("CONFLICT");
  });
  it("pauses the schedule only if the office archive commits", async () => {
    const {
      input: { projectId, trackerId },
    } = await trackerAndInput();
    const office = { projectId, trackerId, archived: true };
    await LocalScheduleRepository.save({
      trackerId,
      timeZone: "Europe/Madrid",
      localTime: "08:00",
      maxCostCredits: 100,
      nextCheckAt: "2030-01-01T07:00:00Z",
    });
    const schedule = await LocalScheduleRepository.get(projectId, trackerId);
    await client.executeMultiple(`
      CREATE TEMP TRIGGER reject_archive BEFORE UPDATE OF archived_at ON local_rank_trackers
      WHEN NEW.alias = 'reject'
      BEGIN SELECT RAISE(ABORT, 'archive failed'); END;
    `);
    await expect(
      LocalSeoService.setOffice({ ...office, alias: "reject" }),
    ).rejects.toThrow("archive failed");
    expect(await LocalScheduleRepository.get(projectId, trackerId)).toEqual(
      schedule,
    );
    await LocalSeoService.setOffice(office);
    expect(
      await LocalScheduleRepository.get(projectId, trackerId),
    ).toMatchObject({
      nextCheckAt: null,
    });
  });
  it("keeps a pinned competitor and the original office after archiving and restoring", async () => {
    mocks.search.mockImplementation(async (points: unknown[]) =>
      points.map(() => ({
        status: "fulfilled",
        value: [{ title: "Another", cid: "rival", rank_absolute: 1 }],
      })),
    );
    const scan = await searchedScan();
    const { projectId, trackerId } = scan;
    await finalizeLocalCheck(projectId, scan.checkId);
    const office = { projectId, trackerId };
    await LocalSeoService.setRival({
      ...office,
      identity: "cid:rival",
      pinned: true,
    });
    await LocalSeoService.setOffice({
      ...office,
      alias: "Terrassa",
      archived: true,
    });
    await expect(
      LocalSeoService.startCheck(
        { ...office, requestId: crypto.randomUUID(), maxCostCredits: 500 },
        customer,
      ),
    ).rejects.toThrow("CONFLICT");
    await LocalSeoService.setOffice({ ...office, archived: false });
    expect(await LocalSeoService.listTrackers(projectId)).toMatchObject([
      { alias: "Terrassa", archivedAt: null, top3Percent: 0, keywordCount: 1 },
    ]);
    expect(
      await LocalSeoService.getTracker(projectId, trackerId),
    ).toMatchObject({ pinned: ["cid:rival"], scans: [{ id: scan.id }] });
  });
  it("uses the immutable request even if the area changes before the workflow starts", async () => {
    const scan = await startedScan();
    await repo.updateTrackerArea(scan.projectId, scan.trackerId, {
      ...movedCenter,
      spacingKm: 5,
      gridSize: 5,
    });
    const [plan] = await prepareLocalCheck(scan.projectId, scan.checkId);
    expect(plan.config).toMatchObject({
      gridSize: 3,
      spacingKm: 2,
      latitude: business.latitude,
    });
    expect(plan.points).toHaveLength(9);
  });
});
