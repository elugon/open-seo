import { beforeEach, expect, it, vi } from "vitest";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { normalizeAiAnswer } from "../providers/dataforseoEvidence";
import {
  ConversationProviderError,
  type dispatchConversation,
  type pollConversation,
} from "../providers/conversationProviders";
import {
  collectAiConversationBatch,
  expireAiConversations,
} from "./aiVisibilityConversations";
import { getRunConversationCosts } from "./aiVisibilityConversationReads";
import { runCheck, startRun } from "./aiVisibilityRuns";
import { loadAiAnswer, loadAiResults } from "./aiVisibilityResults";
import { estimateCost } from "./aiVisibilityCost";
import { saveTracker } from "./aiVisibilitySetup";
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
  dispatch.mockImplementation(async ({ engine, continuationToken }) => {
    if (engine === "google_ai_mode")
      return continuationToken
        ? { followup: explanation, units: 1 }
        : { original: answer, continuationToken: "private-token", units: 1 };
    return { receipt: engine, pending: true, units: null };
  });
  poll.mockResolvedValue({ original: answer, followup: explanation, units: 1 });
});

async function start() {
  const quote = await estimateCost({
    projectId,
    patch: { followupsEnabled: true },
  });
  await saveTracker({
    projectId,
    followupsEnabled: true,
    followupsMaxCostUsd: quote.costUsd,
  });
  const run = await runCheck(
    { projectId, maxCostUsd: quote.runNowCostUsd },
    customer,
  );
  await repo.updateActiveRun(run.id, { status: "running" });
  return { run, quote, rows: await repo.getObservations([run.id]) };
}

it("collects each pair once, reports usage, and calculates visibility from the original answers", async () => {
  const { run, quote, rows } = await start();
  expect(quote).toMatchObject({
    observations: 3,
    followupCount: 3,
    followupsReady: true,
    costUsd: 0.05554,
    runNowCostUsd: 0.05554,
    monthlyCostUsd: 0.22216,
  });
  const ids = rows.map(({ id }) => id);
  await Promise.all([
    collectAiConversationBatch(run.id, ids),
    collectAiConversationBatch(run.id, ids),
  ]);
  for (let round = 0; round < 3; round++)
    await collectAiConversationBatch(run.id, ids);
  expect(dispatch).toHaveBeenCalledTimes(4);
  expect(
    dispatch.mock.calls.every(([request]) => request.prompt === originalPrompt),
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
  const { run, rows } = await start();
  const id = rows.find((row) => row.engine === "google_ai_mode")!.id;
  dispatch.mockResolvedValueOnce({
    original: answer,
    continuationToken: "private-token",
    units: 1,
  });
  dispatch.mockRejectedValueOnce(new ConversationProviderError("ambiguous"));
  await collectAiConversationBatch(run.id, [id]);
  await collectAiConversationBatch(run.id, [id]);
  expect(dispatch).toHaveBeenCalledTimes(2);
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
  const { run, rows } = await start();
  const id = rows.find((row) => row.engine === "gemini")!.id;
  poll.mockResolvedValueOnce({
    original: answer,
    followup: explanation,
    units: null,
    pending: true,
  });
  poll.mockResolvedValueOnce({ units: 2, chargeUsd: 0.003 });

  await collectAiConversationBatch(run.id, [id]);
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
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("revalidates the quote before a new paid check when pricing or availability changes", async () => {
  const { quote } = await start();
  providerEnv.mockResolvedValue("ES:es");
  await expect(
    runCheck({ projectId, maxCostUsd: quote.runNowCostUsd }, customer),
  ).rejects.toMatchObject({ reason: "PROVIDER_NOT_CONFIGURED" });
  expect(dispatch).not.toHaveBeenCalled();
});

it("plans 75 conversations for 25 prompts on the scheduled path and keeps the original query intact", async () => {
  const prompts = Array.from({ length: 24 }, (_, index) => ({
    text: `¿Qué ejercicio ayuda en el caso ${index + 1}?`,
  }));
  const quote = await estimateCost({
    projectId,
    patch: { prompts, followupsEnabled: true },
  });
  expect(quote).toMatchObject({
    observations: 75,
    followupCount: 75,
    costUsd: 1.3885,
    monthlyCostUsd: 5.554,
  });
  await saveTracker({
    projectId,
    prompts,
    followupsEnabled: true,
    followupsMaxCostUsd: quote.costUsd,
  });
  const config = await repo.getConfiguration(projectId);
  if (!config) throw new Error("Missing test tracker");
  const run = await startRun(config, "scheduled", customer);
  const planned = await repo.getObservations([run.id]);
  expect(planned).toHaveLength(75);
  expect(planned.filter((row) => row.prompt === originalPrompt)).toHaveLength(
    3,
  );
  expect(await getRunConversationCosts(run.id)).toMatchObject({
    followups: { expected: 75, pending: 75 },
  });
});

it("expires unresolved receipts without rewriting completed explanations", async () => {
  const { run, rows } = await start();
  const id = rows.find((row) => row.engine === "google_ai_mode")!.id;
  await collectAiConversationBatch(
    run.id,
    rows.map((row) => row.id),
  );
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
