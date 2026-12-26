import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { projects } from "@/db/schema";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { runScheduledAiVisibility } from "./scheduledAiVisibility";
import { configuration } from "./aiVisibilityTestFixtures";

const { testDb, workflow, hosted } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } = await import("../aiVisibilityTestDb");
  return {
    testDb: await createAiVisibilityTestDb(),
    workflow: { create: vi.fn(), get: vi.fn() },
    hosted: vi.fn(),
  };
});
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", AI_VISIBILITY_WORKFLOW: workflow },
}));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));
vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: async () => "dataforseo-key",
  isHostedServerAuthMode: hosted,
}));
vi.mock("@/server/billing/subscription", () => ({
  getOrCreateOrganizationCustomer: async () => ({ id: "organization" }),
  getUsageCreditsRemaining: async () => ({
    monthlyRemaining: 0,
    topupRemaining: 0,
  }),
}));
vi.mock("@/server/email/onboarding-drip", () => ({
  sendCreditsExhaustedEvent: vi.fn(),
}));
vi.mock("./aiVisibilityRetention", () => ({ pruneAiVisibility: vi.fn() }));
vi.mock("@/server/lib/openrouter", () => ({
  requireOpenRouterAccess: async () => ({ apiKey: "test-key" }),
}));
vi.mock(import("../providers/geminiApiConversation"), async (original) => ({
  ...(await original()),
  getGeminiApiPricing: async () => ({
    promptUsdPerToken: 0.000001,
    completionUsdPerToken: 0.000002,
    searchUsdPerRequest: 0.005,
    searchAllowanceUsd: 0.015,
    firstTurnMaxUsd: 0.04,
    secondTurnMaxUsd: 0.02,
    pairMaxUsd: 0.06,
  }),
}));

const due = "2026-09-01T06:00:00.000Z";
async function dueTracker(projectId: string, paused: boolean) {
  const rows = configuration(
    { engines: ["chatgpt"], prompts: [{ text: "Which SEO tools?", paused }] },
    projectId,
  );
  await repo.saveConfiguration(rows);
  await repo.updateTracker(rows.tracker.id, {
    enabled: true,
    nextCheckAt: due,
  });
}

beforeEach(async () => {
  hosted.mockResolvedValue(false);
  await testDb.seedProject();
  await testDb.db.insert(projects).values({
    id: "paused-project",
    organizationId: "organization",
    name: "Paused",
    domain: "paused.example",
  });
});

afterEach(() => vi.useRealTimers());

it.each([
  ["2026-02-01", "2026-02-02", "2026-02-11"],
  ["2026-02-11", "2026-02-12", "2026-02-21"],
  ["2026-12-11", "2026-12-29", "2027-01-01"],
])(
  "claims one run due on %s and advances from %s to %s",
  async (previous, today, next) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${today}T11:00:00Z`));
    await dueTracker("project", false);
    const tracker = await repo.getTracker("project");
    if (!tracker) throw new Error("Missing test tracker");
    await repo.updateTracker(tracker.id, {
      scheduleInterval: "three_times_monthly",
      nextCheckAt: `${previous}T06:43:00.000Z`,
    });

    await runScheduledAiVisibility();
    await runScheduledAiVisibility();

    expect((await repo.getTracker("project"))?.nextCheckAt).toBe(
      `${next}T06:43:00.000Z`,
    );
    expect(await repo.listRuns("project")).toMatchObject([
      { trigger: "scheduled", status: "queued" },
    ]);
  },
);

it("moves every due tracker on, including one whose check cannot start", async () => {
  await dueTracker("paused-project", true);
  await dueTracker("project", false);

  await runScheduledAiVisibility();

  const skipped = await repo.getTracker("paused-project");
  expect(skipped?.nextCheckAt).not.toBe(due);
  expect(skipped?.lastSkipReason).toMatch(/unpause prompts/);
  expect((await repo.getTracker("project"))?.nextCheckAt).not.toBe(due);
  expect(await repo.listRuns("project")).toMatchObject([
    { trigger: "scheduled", status: "queued" },
  ]);
});

it("records a skipped check for credits on the tracker without starting it", async () => {
  hosted.mockResolvedValue(true);
  await dueTracker("project", false);

  await runScheduledAiVisibility();

  expect((await repo.getTracker("project"))?.lastSkipReason).toBe(
    "INSUFFICIENT_CREDITS",
  );
  expect(await repo.listRuns("project")).toEqual([]);
});

it.each([
  { promptCount: 200, secondCount: 225 },
  { promptCount: 300, secondCount: 0 },
])(
  "only counts web answers against the tick budget ($promptCount prompts)",
  async ({ promptCount, secondCount }) => {
    const laterDue = "2026-09-01T07:00:00.000Z";
    const trackers = [
      { id: "project", promptCount, next: due },
      { id: "paused-project", promptCount: 75, next: laterDue },
    ];
    for (const { id, promptCount: count, next } of trackers) {
      const rows = configuration(
        {
          engines: ["chatgpt", "gemini", "google_ai_mode"],
          locationCode: 2724,
          languageCode: "es",
          geminiApiEnabled: true,
          openaiApiEnabled: true,
          openaiApiMaxCostUsd: 12,
          geminiApiMaxCostUsd: 12,
          prompts: Array.from({ length: count }, (_, index) => ({
            text: `¿Qué herramientas existen? Caso ${index + 1}`,
          })),
        },
        id,
      );
      rows.tracker.nextCheckAt = next;
      await repo.saveConfiguration(rows);
    }

    await runScheduledAiVisibility();

    const [first, second] = await Promise.all(
      trackers.map(async ({ id }) => {
        const runs = await repo.listRuns(id);
        return repo.getObservations(runs.map((run) => run.id));
      }),
    );
    expect(first).toHaveLength(promptCount * 3);
    expect(second).toHaveLength(secondCount);
    const next = (await repo.getTracker("paused-project"))?.nextCheckAt;
    if (secondCount === 0) expect(next).toBe(laterDue);
    else expect(next).not.toBe(laterDue);
  },
);
