import {
  business,
  client,
  customer,
  mocks,
  startedScan,
} from "../../../../../tests/localSeoTestSetup";
import type { InArgs, InStatement } from "@libsql/client";
import { expect, it, vi } from "vitest";
import { LocalPointStatus, LocalScanStatus } from "@/shared/local-seo";
import { LocalSeoService } from "./LocalSeoService";
import {
  finalizeLocalCheck,
  prepareLocalCheck,
  searchLocalPoints,
} from "./localSeoCollection";

it("keeps polling if the workflow finishes after the grid was read", async () => {
  const { projectId } = customer;
  const scan = await startedScan();
  const [plan] = await prepareLocalCheck(projectId, scan.checkId);
  mocks.search.mockResolvedValueOnce(
    plan.points.map(() => ({ status: "fulfilled", value: [business] })),
  );

  // Interleave a real write after SQLite has read the pending points but
  // before the service receives those rows. Never mock the query results.
  const execute = client.execute.bind(client);
  const read = vi
    .spyOn(client, "execute")
    .mockImplementation(async (stmt: InStatement, args?: InArgs) => {
      const result =
        typeof stmt === "string"
          ? await execute(stmt, args)
          : await execute(stmt);
      const sql = typeof stmt === "string" ? stmt : stmt.sql;
      if (sql.includes("local_rank_points")) {
        read.mockRestore();
        await searchLocalPoints(plan, plan.points, customer);
        await finalizeLocalCheck(projectId, scan.checkId);
      }
      return result;
    });
  try {
    const before = await LocalSeoService.getScan(projectId, scan.id);
    expect(before.scan.status).toBe(LocalScanStatus.Running);
    expect(before.points).toHaveLength(plan.points.length);
    expect(
      before.points.every((p) => p.status === LocalPointStatus.Pending),
    ).toBe(true);
    expect(before.results).toEqual([]);

    const after = await LocalSeoService.getScan(projectId, scan.id);
    expect(after.scan.status).toBe(LocalScanStatus.Completed);
    expect(after.points).toHaveLength(plan.points.length);
    expect(after.results).toHaveLength(plan.points.length);
  } finally {
    read.mockRestore();
  }
});
