import { readFileSync } from "node:fs";
import type { Client } from "@libsql/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { LocalScheduleService as service } from "./LocalScheduleService";
import { runScheduledLocalChecks } from "./scheduledLocalChecks";
import { localScheduleInstant } from "@/shared/local-schedule";
import { updateLocalKeywordsSchema } from "@/types/schemas/local-seo";
import { AppError } from "@/server/lib/errors";

const mocks = vi.hoisted(() => ({
  db: null as Client | null,
  start:
    vi.fn<
      (
        input: { requestId: string },
        customer: unknown,
        guard: () => Promise<boolean>,
      ) => Promise<{ id: string; status: string }>
    >(),
  getTracker: vi.fn(),
  paid: vi.fn(),
  hosted: vi.fn(),
}));
vi.mock("@/db", async () => {
  const { createClient } = await import("@libsql/client");
  const { drizzle } = await import("drizzle-orm/libsql");
  mocks.db = createClient({ url: "file::memory:" });
  return { db: drizzle(mocks.db) };
});
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("./LocalSeoService", () => ({
  LocalSeoService: { startCheck: mocks.start, getTracker: mocks.getTracker },
}));
vi.mock("@/server/lib/runtime-env", () => ({
  isHostedServerAuthMode: mocks.hosted,
}));
vi.mock("@/server/billing/subscription", () => ({
  customerHasPaidPlan: mocks.paid,
}));

const db = mocks.db;
if (!db) throw new Error("Missing test database");
const actor = { role: "owner", projectAccessRole: "admin" } as const;
const schedule = {
  firstDate: "2027-03-19",
  localTime: "10:00",
  timeZone: "Europe/Madrid",
  maxCostCredits: 300,
};
const office = { projectId: "project-a", trackerId: "terrassa" };
const get = () => service.get(actor, office.projectId, office.trackerId);
const enable = (trackerId = office.trackerId) =>
  service.update(actor, { ...office, trackerId, schedule });
const due = () => vi.setSystemTime(new Date("2027-03-19T09:00:00Z"));

beforeAll(async () => {
  await db.executeMultiple(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE user(id TEXT PRIMARY KEY);
    CREATE TABLE projects(id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, archived_at TEXT);
    INSERT INTO projects VALUES('project-a','org-a',NULL);
    ${readFileSync("drizzle/sqlite/0060_reflective_wrecker.sql", "utf8")}
    ${readFileSync("drizzle/sqlite/0079_local_history.sql", "utf8")}
    INSERT INTO local_rank_trackers (id,project_id,title,latitude,longitude,grid_size,spacing_km,language_code,created_at)
      VALUES ('terrassa','project-a','TaxFactory',41,2,3,2,'es','2027-01-01'),('valencia','project-a','TaxFactory',39,0,3,2,'es','2027-01-01');
  `);
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-18T10:00:00Z"));
  await db.execute("DELETE FROM local_rank_schedules");
  mocks.getTracker.mockResolvedValue({
    tracker: {},
    checks: [],
    estimate: { searches: 90, costCredits: 277 },
  });
  mocks.start.mockImplementation(
    async ({ requestId }: { requestId: string }) => ({
      id: requestId,
      status: "running",
    }),
  );
  mocks.hosted.mockResolvedValue(false);
  mocks.paid.mockResolvedValue(true);
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => db.close());

describe("local schedule", () => {
  it("accepts 30 local keywords and rejects a 31st", () => {
    const input = {
      ...office,
      trackerId: crypto.randomUUID(),
      keywords: Array.from({ length: 30 }, (_, i) => `term ${i}`),
    };
    expect(updateLocalKeywordsSchema.safeParse(input).success).toBe(true);
    input.keywords.push("extra");
    expect(updateLocalKeywordsSchema.safeParse(input).success).toBe(false);
  });

  it("runs two large offices on successive ticks without repeating either", async () => {
    mocks.getTracker.mockResolvedValue({
      tracker: {},
      checks: [],
      estimate: { searches: 750, costCredits: 2257 },
    });
    for (const trackerId of ["terrassa", "valencia"]) {
      await service.update(actor, {
        ...office,
        trackerId,
        schedule: { ...schedule, maxCostCredits: 2257 },
      });
    }
    due();
    await runScheduledLocalChecks();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    await runScheduledLocalChecks();
    await runScheduledLocalChecks();
    expect(mocks.start).toHaveBeenCalledTimes(2);
    expect(mocks.start.mock.calls.map(([input]) => input)).toEqual([
      expect.objectContaining({ trackerId: "terrassa" }),
      expect.objectContaining({ trackerId: "valencia" }),
    ]);
  });

  it("takes a slot only once across concurrent ticks and keeps Madrid time across DST", async () => {
    await enable();
    expect((await get())?.nextCheckAt).toBe("2027-03-19T09:00:00.000Z");
    due();
    await Promise.all([runScheduledLocalChecks(), runScheduledLocalChecks()]);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledWith(
      expect.objectContaining({ maxCostCredits: 300 }),
      expect.objectContaining({
        projectId: "project-a",
        organizationId: "org-a",
      }),
      expect.any(Function),
    );
    expect((await get())?.nextCheckAt).toBe("2027-04-02T08:00:00.000Z");
    expect(mocks.paid).not.toHaveBeenCalled();
  });
  it("chooses one instant on a fold and shifts forward over a gap", () => {
    expect(localScheduleInstant("2027-03-28", "02:30", "Europe/Madrid")).toBe(
      "2027-03-28T01:30:00.000Z",
    );
    expect(localScheduleInstant("2027-10-31", "02:30", "Europe/Madrid")).toBe(
      "2027-10-31T00:30:00.000Z",
    );
  });
  it("refuses client or collaborator access to schedule budgets", async () => {
    for (const projectAccessRole of ["viewer", "collaborator"] as const) {
      const restricted = { role: "member", projectAccessRole };
      await expect(
        service.get(restricted, office.projectId, office.trackerId),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        service.update(restricted, { ...office, schedule }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
  it("cannot pause or inspect another project's office", async () => {
    await enable();
    await service.update(actor, {
      ...office,
      projectId: "other",
      schedule: null,
    });
    expect(await service.get(actor, "other", office.trackerId)).toBeNull();
    expect((await get())?.nextCheckAt).not.toBeNull();
  });
  it("pauses before buying a changed configuration without blocking the next office", async () => {
    await enable();
    await enable("valencia");
    mocks.getTracker.mockResolvedValueOnce({
      tracker: {},
      checks: [],
      estimate: { costCredits: 301, searches: 100 },
    });
    due();
    await runScheduledLocalChecks();
    expect((await get())?.nextCheckAt).toBeNull();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledWith(
      expect.objectContaining({ trackerId: "valencia" }),
      expect.anything(),
      expect.any(Function),
    );
  });
  it("reuses the same request ID after a manual overlap and uncertain queue admission", async () => {
    await enable();
    due();
    mocks.start
      .mockResolvedValueOnce({ id: "manual", status: "running" })
      .mockImplementationOnce(async ({ requestId }: { requestId: string }) => ({
        id: requestId,
        status: "queued",
      }));
    for (let i = 0; i < 3; i++) await runScheduledLocalChecks();
    expect(mocks.start).toHaveBeenCalledTimes(3);
    expect(
      new Set(mocks.start.mock.calls.map(([input]) => input.requestId)).size,
    ).toBe(1);
    expect(
      (await db.execute("SELECT outcome FROM local_rank_occurrences")).rows,
    ).toEqual([{ outcome: "submitted" }]);
  });
  it("reconciles an unconfirmed start without issuing another paid check", async () => {
    await enable();
    due();
    mocks.start.mockImplementationOnce(async ({ requestId }) => ({
      id: requestId,
      status: "queued",
    }));
    await runScheduledLocalChecks();
    const id = mocks.start.mock.calls[0][0].requestId;
    mocks.getTracker.mockResolvedValueOnce({
      tracker: {},
      estimate: { searches: 90, costCredits: 277 },
      checks: [{ id, status: "failed" }],
    });
    await runScheduledLocalChecks();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(
      (await db.execute("SELECT outcome FROM local_rank_occurrences")).rows,
    ).toEqual([{ outcome: "missed" }]);
    expect((await get())?.nextCheckAt).toBe("2027-04-02T08:00:00.000Z");
  });
  it("keeps a pause made during admission even if a late check reports success", async () => {
    await enable();
    due();
    mocks.start.mockImplementationOnce(
      async ({ requestId }, _customer, guard) => {
        expect(await guard()).toBe(true);
        await service.update(actor, { ...office, schedule: null });
        expect(await guard()).toBe(false);
        return { id: requestId, status: "running" };
      },
    );
    await runScheduledLocalChecks();
    expect((await get())?.nextCheckAt).toBeNull();
  });
  it("records the missed day and never replays old searches", async () => {
    await enable();
    vi.setSystemTime(new Date("2027-04-09T08:00:00Z"));
    await runScheduledLocalChecks();
    expect(mocks.start).not.toHaveBeenCalled();
    expect((await get())?.nextCheckAt).toBe("2027-04-16T08:00:00.000Z");
  });
  it("pauses on insufficient credit until explicit reactivation", async () => {
    await enable();
    mocks.start.mockRejectedValueOnce(new AppError("INSUFFICIENT_CREDITS"));
    due();
    await runScheduledLocalChecks();
    await runScheduledLocalChecks();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect((await get())?.nextCheckAt).toBeNull();
  });
  it("honors a pause during the external subscription check", async () => {
    await enable();
    mocks.hosted.mockResolvedValue(true);
    mocks.paid.mockImplementationOnce(async () => {
      await service.update(actor, { ...office, schedule: null });
      return true;
    });
    due();
    await runScheduledLocalChecks();
    expect(mocks.start).not.toHaveBeenCalled();
    expect((await get())?.nextCheckAt).toBeNull();
  });
});
