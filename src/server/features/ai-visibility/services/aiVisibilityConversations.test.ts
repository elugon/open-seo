import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { normalizeAiAnswer } from "../providers/dataforseoEvidence";
import { collectAiConversationBatch } from "./aiVisibilityConversations";
import { getRunConversationCosts } from "./aiVisibilityConversationReads";
import { startRun } from "./aiVisibilityRuns";
import { loadAiAnswer } from "./aiVisibilityResults";
import { saveAiAnswer } from "./aiVisibilityAnswerEvidence";
import { estimateCost } from "./aiVisibilityCost";
import { saveTracker } from "./aiVisibilitySetup";
import { setSchedule } from "./aiVisibilitySchedule";
import { configuration, customer } from "./aiVisibilityTestFixtures";
const { testDb, workflow } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } = await import("../aiVisibilityTestDb");
  return {
    testDb: await createAiVisibilityTestDb(),
    workflow: { create: vi.fn(), get: vi.fn() },
  };
});
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", AI_VISIBILITY_WORKFLOW: workflow },
}));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));
vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: async (name: string) =>
    name === "AUTH_MODE" ? "local_noauth" : "test-key",
  isHostedServerAuthMode: async () => false,
}));

const projectId = "project";
const originalPrompt =
  "¿Qué app ayuda a elegir entrenamientos de cinco minutos? 🏃";
const answer = normalizeAiAnswer(
  "Otra App es una alternativa.",
  [{ url: "https://other.example/" }],
  null,
);
const explanation = normalizeAiAnswer(
  "OpenSEO necesitaría mostrar ejemplos.",
  [{ url: "https://openseo.so/examples" }],
  null,
);

beforeEach(async () => {
  await testDb.seedProject();
  await repo.saveConfiguration(
    configuration({
      engines: ["chatgpt", "gemini", "google_ai_mode"],
      locationCode: 2724,
      languageCode: "es",
      prompts: [{ text: originalPrompt }],
    }),
  );
  workflow.get.mockResolvedValue({
    status: async () => ({ status: "running" }),
  });
});

afterEach(() => vi.useRealTimers());

async function seedLegacyRun() {
  const config = await repo.getConfiguration(projectId);
  if (!config || !config.prompts[0]) throw new Error("Missing test tracker");
  const now = new Date().toISOString();
  const run = {
    id: randomUUID(),
    trackerId: config.tracker.id,
    projectId,
    trigger: "manual" as const,
    status: "running" as const,
    locationCode: 2724,
    languageCode: "es",
    createdAt: now,
  };
  const rows = [
    { engine: "chatgpt", methodology: "brightdata", priceMicros: 1500 },
    { engine: "gemini", methodology: "apify", priceMicros: 2020 },
    { engine: "google_ai_mode", methodology: "serpapi", priceMicros: 25000 },
  ] as const;
  const observations = rows.map(({ engine, methodology }) => ({
    id: randomUUID(),
    runId: run.id,
    promptId: config.prompts[0].id,
    engine,
    methodology,
    branded: false,
    status: "pending" as const,
  }));
  await repo.createRun(
    run,
    observations,
    observations.map(({ id }, index) => ({
      observationId: id,
      prompt: "¿Qué evidencia le falta a OpenSEO?",
      version: 1,
      brandName: "OpenSEO",
      brandDomain: "openseo.so",
      priceMicros: rows[index].priceMicros,
      status: "pending",
    })),
  );
  const [brightdata, apify, serpapi] = observations;
  if (!brightdata || !apify || !serpapi)
    throw new Error("Missing test observations");
  return { run, rows: [brightdata, apify, serpapi] as const };
}

it("rejects reactivating retired web conversations even if keys are present", async () => {
  await expect(
    saveTracker({
      projectId,
      followupsEnabled: true,
      followupsMaxCostUsd: 1,
    }),
  ).rejects.toMatchObject({
    reason: "PROVIDER_NOT_CONFIGURED",
    message:
      "Web conversation providers were retired. Web tracking uses DataForSEO.",
  });
});

it("plans 75 DataForSEO observations even if the old tracker had explanations enabled", async () => {
  await saveTracker({
    projectId,
    prompts: Array.from({ length: 24 }, (_, index) => ({
      text: `¿Qué ejercicio ayuda en el caso ${index + 1}?`,
    })),
  });
  await testDb.client.execute(
    "update ai_trackers set followups_enabled = 1, followups_max_cost_micros = 1000000",
  );
  expect(await estimateCost({ projectId })).toMatchObject({
    observations: 75,
    followupsReady: false,
    costUsd: 0.09,
    monthlyCostUsd: 0.36,
  });
  const config = await repo.getConfiguration(projectId);
  if (!config) throw new Error("Missing test tracker");
  const run = await startRun(config, "scheduled", customer);
  const planned = await repo.getObservations([run.id]);
  expect(planned).toHaveLength(75);
  expect(planned.filter((row) => row.prompt === originalPrompt)).toHaveLength(
    3,
  );
  expect(planned.every((row) => row.methodology === null)).toBe(true);
  expect(await getRunConversationCosts(run.id)).toBeNull();
});

it.each([
  {
    scenario: "a slot missed while paused",
    enabled: false,
    previous: "2026-12-01T06:43:00.000Z",
    next: "2026-12-21T06:43:00.000Z",
  },
  {
    scenario: "a paused slot at the time of reactivation",
    enabled: false,
    previous: "2026-12-11T06:43:00.000Z",
    next: "2026-12-21T06:43:00.000Z",
  },
  {
    scenario: "a future slot on a paused tracker",
    enabled: false,
    previous: "2026-12-21T06:43:00.000Z",
    next: "2026-12-21T06:43:00.000Z",
  },
  {
    scenario: "a due slot on an active tracker",
    enabled: true,
    previous: "2026-12-01T06:43:00.000Z",
    next: "2026-12-01T06:43:00.000Z",
  },
])(
  "sets the next slot for $scenario without starting a baseline",
  async ({ enabled, previous, next }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-11T06:43:00.000Z"));
    const tracker = await repo.getTracker(projectId);
    if (!tracker) throw new Error("Missing test tracker");
    await repo.updateTracker(tracker.id, {
      enabled,
      scheduleInterval: "three_times_monthly",
      nextCheckAt: previous,
    });

    const result = await setSchedule({ projectId, enabled: true }, customer);

    expect(result).toMatchObject({
      state: {
        tracker: {
          enabled: true,
          scheduleInterval: "three_times_monthly",
          nextCheckAt: next,
        },
      },
      run: null,
    });
    expect(workflow.create).not.toHaveBeenCalled();
  },
);

it("saves the approved schedule when only the live baseline exceeds the retired cap", async () => {
  await testDb.client.execute(
    "update ai_trackers set enabled = 0, followups_enabled = 1, followups_max_cost_micros = 6000",
  );

  const result = await setSchedule(
    { projectId, enabled: true, scheduleInterval: "monthly" },
    customer,
  );

  expect(result).toMatchObject({
    state: {
      tracker: {
        enabled: true,
        scheduleInterval: "monthly",
        lastSkipReason: "COST_LIMIT_EXCEEDED",
      },
    },
    run: null,
  });
  expect(workflow.create).not.toHaveBeenCalled();
});

it("leaves the schedule untouched when the queued price exceeds the retired cap", async () => {
  await testDb.client.execute(
    "update ai_trackers set enabled = 0, followups_enabled = 1, followups_max_cost_micros = 3599",
  );
  const previous = await repo.getTracker(projectId);

  await expect(
    setSchedule(
      { projectId, enabled: true, scheduleInterval: "monthly" },
      customer,
    ),
  ).rejects.toMatchObject({ reason: "COST_LIMIT_EXCEEDED" });

  expect(await repo.getTracker(projectId)).toEqual(previous);
  expect(workflow.create).not.toHaveBeenCalled();
});

it("closes retired work during collection without contacting a provider or losing recorded evidence and charges", async () => {
  const {
    run,
    rows: [brightdata, apify, serpapi],
  } = await seedLegacyRun();
  const brands = [{ own: true, name: "OpenSEO", domain: "openseo.so" }];
  await saveAiAnswer(apify.id, answer, brands);
  await saveAiAnswer(serpapi.id, answer, brands);
  await conversations.saveFollowup(
    apify.id,
    { status: "completed", answerMarkdown: explanation.answerMarkdown },
    explanation.citations,
  );
  for (const [id, step, receipt, finalizedAt, units, charge, token] of [
    [apify.id, 1, "completed-receipt", run.createdAt, 2, 3000, null],
    [serpapi.id, 1, "first-turn-receipt", run.createdAt, 1, null, "token"],
    [serpapi.id, 2, "accepted-receipt", null, null, null, null],
  ] as const) {
    await testDb.client.execute({
      sql: `INSERT INTO ai_followup_operations
        (observation_id, step, receipt, started_at, finalized_at, units, charge_micros, continuation_token)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        step,
        receipt,
        run.createdAt,
        finalizedAt,
        units,
        charge,
        token,
      ],
    });
  }

  const fetchProvider = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Retired provider called"));
  try {
    const remaining = await collectAiConversationBatch(run.id, [
      brightdata.id,
      apify.id,
      serpapi.id,
    ]);
    expect(fetchProvider).not.toHaveBeenCalled();
    expect(remaining).toEqual([]);
  } finally {
    fetchProvider.mockRestore();
  }
  expect(
    await loadAiAnswer({ projectId, observationId: apify.id }),
  ).toMatchObject({
    answerMarkdown: answer.answerMarkdown,
    sources: [{ url: "https://other.example/" }],
    followup: {
      status: "completed",
      answerMarkdown: explanation.answerMarkdown,
      sources: [{ url: "https://openseo.so/examples" }],
    },
  });
  expect(
    await loadAiAnswer({ projectId, observationId: serpapi.id }),
  ).toMatchObject({
    answerMarkdown: answer.answerMarkdown,
    followup: { status: "reconciliation_required", answerMarkdown: null },
  });
  expect(
    await loadAiAnswer({ projectId, observationId: brightdata.id }),
  ).toMatchObject({
    followup: { status: "unavailable" },
  });
  const costs = await getRunConversationCosts(run.id);
  expect(costs).toMatchObject({
    followups: {
      expected: 3,
      pending: 0,
      completed: 1,
      unavailable: 1,
      unconfirmed: 1,
    },
  });
  expect(
    costs?.usage.find(({ provider }) => provider === "brightdata"),
  ).toMatchObject({
    confirmedUnits: 0,
    estimatedUnits: 1,
  });
  expect(
    costs?.usage.find(({ provider }) => provider === "apify"),
  ).toMatchObject({
    confirmedUnits: 2,
    estimatedUnits: 2,
    estimatedUsd: 0.00404,
    confirmedChargeUsd: 0.003,
  });
  expect(
    costs?.usage.find(({ provider }) => provider === "serpapi"),
  ).toMatchObject({
    confirmedUnits: 1,
    estimatedUnits: 2,
    equivalentUsd: 0.025,
    unknownOperations: 1,
    confirmedChargeUsd: null,
  });
  const result = await testDb.client.execute({
    sql: "SELECT receipt, continuation_token FROM ai_followup_operations WHERE observation_id = ? ORDER BY step",
    args: [serpapi.id],
  });
  expect(
    result.rows.map((row) => [row.receipt, row.continuation_token]),
  ).toEqual([
    ["first-turn-receipt", null],
    ["accepted-receipt", null],
  ]);
});
