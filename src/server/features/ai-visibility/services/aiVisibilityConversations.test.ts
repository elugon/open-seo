import { beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { normalizeAiAnswer } from "../providers/dataforseoEvidence";
import {
  type dispatchConversation,
  type pollConversation,
} from "../providers/conversationProviders";
import {
  collectAiConversationBatch,
  expireAiConversations,
} from "./aiVisibilityConversations";
import { getRunConversationCosts } from "./aiVisibilityConversationReads";
import { startRun } from "./aiVisibilityRuns";
import { loadAiAnswer, loadAiResults } from "./aiVisibilityResults";
import { estimateCost } from "./aiVisibilityCost";
import { saveTracker } from "./aiVisibilitySetup";
import { setSchedule } from "./aiVisibilitySchedule";
import { configuration, customer } from "./aiVisibilityTestFixtures";
const { testDb, dispatch, poll, workflow, providerEnv } = await vi.hoisted(
  async () => {
    const { createAiVisibilityTestDb } = await import("../aiVisibilityTestDb");
    return {
      testDb: await createAiVisibilityTestDb(),
      workflow: { create: vi.fn(), get: vi.fn() },
      dispatch: vi.fn<typeof dispatchConversation>(),
      poll: vi.fn<typeof pollConversation>(),
      providerEnv: vi.fn<(name: string) => Promise<string | undefined>>(),
    };
  },
);
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", AI_VISIBILITY_WORKFLOW: workflow },
}));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));
vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: providerEnv,
  isHostedServerAuthMode: async () => false,
}));
vi.mock(import("../providers/conversationProviders"), async (original) => ({
  ...(await original()),
  dispatchConversation: dispatch,
  pollConversation: poll,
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
  providerEnv.mockImplementation(async (name) => {
    if (name === "AUTH_MODE") return "local_noauth";
    if (name === "AI_FOLLOWUP_MARKETS") return "ES:es";
    if (name.includes("RESIDENTIAL")) return "0.0018";
    if (name.includes("BRIGHTDATA") && name.includes("USD")) return "0.0015";
    if (name.includes("APIFY") && name.includes("USD")) return "0.00022";
    if (name.includes("SERPAPI") && name.includes("USD")) return "0.025";
    return "test-key";
  });
  poll.mockResolvedValue({ original: answer, followup: explanation, units: 1 });
});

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
  return { run, rows: observations };
}

async function accepted(id: string, step = 1) {
  expect(await conversations.claimOperation(id, step)).toBe(true);
  await conversations.updateOperation(id, step, {
    receipt: "accepted-" + step,
  });
}

it("reconciles accepted legacy receipts and calculates visibility from the original answers", async () => {
  const { run, rows } = await seedLegacyRun();
  const ids = rows.map(({ id }) => id);
  const serp = rows.find((row) => row.engine === "google_ai_mode")!;
  for (const id of ids) await accepted(id);
  await conversations.updateOperation(serp.id, 1, {
    finalizedAt: new Date().toISOString(),
    units: 1,
    continuationToken: "private-token",
  });
  await accepted(serp.id, 2);
  await collectAiConversationBatch(run.id, ids);
  await collectAiConversationBatch(run.id, ids);
  expect(dispatch).not.toHaveBeenCalled();
  expect(poll).toHaveBeenCalledTimes(3);
  expect(
    poll.mock.calls.every(([request]) => request.prompt === originalPrompt),
  ).toBe(true);
  for (const { id } of rows) {
    const detail = await loadAiAnswer({ projectId, observationId: id });
    expect(detail).toMatchObject({
      sources: [{ url: "https://other.example/" }],
      followup: {
        status: "completed",
        answerMarkdown: explanation.answerMarkdown,
        sources: [{ url: "https://openseo.so/examples" }],
      },
    });
    expect(detail.followup?.prompt).toContain("OpenSEO");
  }
  expect(
    (
      await loadAiResults({
        projectId,
        runId: run.id,
        limit: 10,
        branded: "neutral",
        competitorGap: false,
        includeHistory: false,
      })
    ).summaries,
  ).toContainEqual(
    expect.objectContaining({
      own: true,
      answers: 3,
      mentions: 0,
      citations: 0,
    }),
  );
  const costs = await getRunConversationCosts(run.id);
  expect(costs?.followups).toMatchObject({ expected: 3, completed: 3 });
  expect(costs?.usage.find(({ provider }) => provider === "serpapi")).toEqual({
    provider: "serpapi",
    estimatedUnits: 2,
    confirmedUnits: 2,
    equivalentUsd: 0.05,
    unknownOperations: 0,
    confirmedChargeUsd: null,
    unit: "searches",
    estimatedUsd: 0.05,
  });
  const tokens = await testDb.client.execute(
    "select continuation_token from ai_followup_operations where continuation_token is not null",
  );
  expect(tokens.rows).toHaveLength(0);
});

it("preserves the original answer when a continuation has an unknown outcome and never buys it again", async () => {
  const { run, rows } = await seedLegacyRun();
  const id = rows.find((row) => row.engine === "google_ai_mode")!.id;
  await accepted(id);
  expect(await conversations.claimOperation(id, 2)).toBe(true);
  await conversations.updateOperation(id, 2, {
    startedAt: "2026-09-05T12:00:00.000Z",
  });
  poll.mockResolvedValueOnce({
    original: answer,
    continuationToken: "private-token",
    units: 1,
  });
  await collectAiConversationBatch(run.id, [id]);
  await collectAiConversationBatch(run.id, [id]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(poll).toHaveBeenCalledTimes(1);
  expect(await loadAiAnswer({ projectId, observationId: id })).toMatchObject({
    answerMarkdown: answer.answerMarkdown,
    followup: { status: "reconciliation_required", answerMarkdown: null },
  });
  const costs = await getRunConversationCosts(run.id);
  expect(
    costs?.usage.find(({ provider }) => provider === "serpapi"),
  ).toMatchObject({
    confirmedUnits: 1,
    unknownOperations: 1,
  });
});

it("keeps Apify evidence visible while waiting for the actor to confirm the charge", async () => {
  const { run, rows } = await seedLegacyRun();
  const id = rows.find((row) => row.engine === "gemini")!.id;
  await accepted(id);
  poll.mockResolvedValueOnce({
    original: answer,
    followup: explanation,
    units: null,
    pending: true,
  });
  poll.mockResolvedValueOnce({ units: 2, chargeUsd: 0.003 });

  await collectAiConversationBatch(run.id, [id]);
  expect(await loadAiAnswer({ projectId, observationId: id })).toMatchObject({
    answerMarkdown: answer.answerMarkdown,
    followup: {
      status: "pending",
      answerMarkdown: explanation.answerMarkdown,
      sources: [{ url: "https://openseo.so/examples" }],
    },
  });
  expect(
    (await getRunConversationCosts(run.id))?.usage.find(
      ({ provider }) => provider === "apify",
    ),
  ).toMatchObject({
    confirmedUnits: 0,
    unknownOperations: 1,
    confirmedChargeUsd: null,
  });

  await collectAiConversationBatch(run.id, [id]);
  expect(await loadAiAnswer({ projectId, observationId: id })).toMatchObject({
    answerMarkdown: answer.answerMarkdown,
    followup: {
      status: "completed",
      answerMarkdown: explanation.answerMarkdown,
      sources: [{ url: "https://openseo.so/examples" }],
    },
  });
  expect(
    (await getRunConversationCosts(run.id))?.usage.find(
      ({ provider }) => provider === "apify",
    ),
  ).toMatchObject({
    confirmedUnits: 2,
    unknownOperations: 0,
    confirmedChargeUsd: 0.003,
  });
  expect(dispatch).not.toHaveBeenCalled();
});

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
  expect(dispatch).not.toHaveBeenCalled();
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

it("cancels a queued legacy conversation with no accepted operation", async () => {
  const { run, rows } = await seedLegacyRun();
  const id = rows[0].id;
  expect(await collectAiConversationBatch(run.id, [id])).toEqual([]);
  expect(await conversations.getFollowup(id)).toMatchObject({
    status: "unavailable",
  });
  expect(await conversations.getOperation(id, 1)).toBeNull();
  expect(dispatch).not.toHaveBeenCalled();
  expect(poll).not.toHaveBeenCalled();
});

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

it("expires unresolved receipts without rewriting completed explanations", async () => {
  const { run, rows } = await seedLegacyRun();
  const id = rows.find((row) => row.engine === "google_ai_mode")!.id;
  for (const row of rows) await accepted(row.id);
  await collectAiConversationBatch(run.id, [id]);
  await expireAiConversations(run.id);
  expect(await loadAiAnswer({ projectId, observationId: id })).toMatchObject({
    followup: {
      status: "completed",
      answerMarkdown: explanation.answerMarkdown,
    },
  });
  expect(await getRunConversationCosts(run.id)).toMatchObject({
    followups: {
      expected: 3,
      pending: 0,
      completed: 1,
      failed: 0,
      unavailable: 0,
      unconfirmed: 2,
    },
  });
});
