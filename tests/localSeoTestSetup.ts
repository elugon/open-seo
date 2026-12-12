import { readFileSync } from "node:fs";
import type { Client, InValue } from "@libsql/client";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { afterAll, beforeAll, beforeEach, vi } from "vitest";

import { LocalSeoService } from "@/server/features/local-seo/services/LocalSeoService";
import {
  prepareLocalCheck,
  searchLocalPoints,
} from "@/server/features/local-seo/services/localSeoCollection";
import { LocalSeoRepository as repo } from "@/server/features/local-seo/repositories/LocalSeoRepository";

const mocks = vi.hoisted(() => ({
  client: null as Client | null,
  database: null as LibSQLDatabase | null,
  createWorkflow: vi.fn(),
  workflowStatus: vi.fn(),
  profile: vi.fn(),
  search: vi.fn(),
  hosted: vi.fn(),
  credits: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { createClient } = await import("@libsql/client");
  const { drizzle } = await import("drizzle-orm/libsql");
  mocks.client = createClient({ url: "file::memory:" });
  mocks.database = drizzle(mocks.client);
  return { db: mocks.database };
});
vi.mock("@/db/runBatch", () => ({
  runBatch: async (
    build: (
      tx: Pick<LibSQLDatabase, "insert" | "update" | "delete">,
    ) => { toSQL: () => { sql: string; params: InValue[] } }[],
  ) => {
    if (!mocks.database || !mocks.client)
      throw new Error("Database not initialized");
    await mocks.client.batch(
      build(mocks.database).map((query) => {
        const { sql, params } = query.toSQL();
        return { sql, args: params };
      }),
      "write",
    );
  },
}));
vi.mock("cloudflare:workers", () => ({
  env: {
    LOCAL_RANK_WORKFLOW: {
      create: mocks.createWorkflow,
      get: async () => ({ status: mocks.workflowStatus }),
    },
  },
}));
vi.mock("@/server/lib/dataforseo", () => ({
  createDataforseoClient: () => ({
    serp: { localBatch: mocks.search },
    business: { myBusinessInfo: mocks.profile },
  }),
}));
vi.mock("@/server/lib/runtime-env", () => ({
  isHostedServerAuthMode: mocks.hosted,
}));
vi.mock("@/server/billing/subscription", () => ({
  getOrCreateOrganizationCustomer: async (customer: {
    organizationId: string;
  }) => ({ id: customer.organizationId }),
  getUsageCreditsRemaining: mocks.credits,
}));

export const customer = {
  projectId: "project-a",
  organizationId: "org-a",
  userId: "user-a",
  userEmail: "test@example.com",
};
export const business = {
  title: "Branch Books",
  address: "Portland",
  cid: "own-listing",
  placeId: null,
  latitude: 45.52,
  longitude: -122.68,
};
if (!mocks.client) throw new Error("Database not initialized");

export const client = mocks.client;
beforeAll(async () => {
  await client.executeMultiple(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE projects (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, archived_at TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT NOT NULL);
    INSERT INTO user VALUES ('user-a','A'),('user-b','B');
    ${readFileSync("drizzle/sqlite/0060_reflective_wrecker.sql", "utf8")}
    ${readFileSync("drizzle/sqlite/0079_local_history.sql", "utf8")}
  `);
});
afterAll(() => client.close());
beforeEach(async () => {
  mocks.createWorkflow.mockResolvedValue({ id: "workflow" });
  mocks.workflowStatus.mockResolvedValue({ status: "running" });
  mocks.search.mockImplementation(async (searches: unknown[]) =>
    searches.map(() => ({ status: "fulfilled", value: [] })),
  );
  mocks.profile.mockResolvedValue(null);
  mocks.hosted.mockResolvedValue(false);
  mocks.credits.mockResolvedValue({ monthlyRemaining: 0, topupRemaining: 0 });
  await client.executeMultiple(
    "DELETE FROM projects; INSERT INTO projects VALUES ('project-a', 'org-a', NULL), ('project-b', 'org-b', NULL);",
  );
});

export async function trackerAndInput(
  gridSize: 3 | 5 = 3,
  keywords = ["bookstore"],
) {
  const tracker = await LocalSeoService.createTracker(
    {
      projectId: customer.projectId,
      business,
      keywords,
      gridSize,
      spacingKm: 2,
    },
    "en",
  );
  const state = await LocalSeoService.getTracker(
    customer.projectId,
    tracker.id,
  );
  return {
    tracker,
    input: {
      projectId: customer.projectId,
      trackerId: tracker.id,
      requestId: crypto.randomUUID(),
      maxCostCredits: state.estimate.costCredits,
    },
  };
}

/** 5×5 points, 5 km apart, centered 11 km north of the listing. */
export const movedCenter = { latitude: 45.62, longitude: -122.68 };
export const changeToMetroArea = (projectId: string, trackerId: string) =>
  LocalSeoService.updateArea({
    projectId,
    trackerId,
    gridSize: 5,
    spacingKm: 5,
    ...movedCenter,
  });

export async function startedScan() {
  const { input } = await trackerAndInput();
  const check = await LocalSeoService.startCheck(input, customer);
  const [scan] = await repo.getScansForCheck(customer.projectId, check.id);
  return scan;
}

export async function searchedScan() {
  const scan = await startedScan();
  const [plan] = await prepareLocalCheck(customer.projectId, scan.checkId);
  await searchLocalPoints(plan, plan.points, customer);
  return scan;
}

export { mocks };
