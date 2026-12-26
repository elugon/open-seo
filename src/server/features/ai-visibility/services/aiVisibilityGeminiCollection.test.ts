import { beforeEach, expect, it, vi } from "vitest";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { ConversationProviderError } from "../providers/conversationProviderError";
import { normalizeAiAnswer } from "../providers/dataforseoEvidence";
import type * as Gemini from "../providers/geminiApiConversation";
import { collectAiConversationBatch } from "./aiVisibilityConversations";
import { getRunConversationCosts } from "./aiVisibilityConversationReads";
import { loadAiAnswer } from "./aiVisibilityResults";
import { estimateCost } from "./aiVisibilityCost";
import { runCheck } from "./aiVisibilityRuns";
import { prepareAiRun } from "./aiVisibilityCollection";
import { configuration, customer } from "./aiVisibilityTestFixtures";

const { testDb, first, second, quote, generationCharge, workflow } =
  await vi.hoisted(async () => {
    const { createAiVisibilityTestDb } = await import("../aiVisibilityTestDb");
    return {
      testDb: await createAiVisibilityTestDb(),
      first: vi.fn<typeof Gemini.startGeminiApiConversation>(),
      second: vi.fn<typeof Gemini.continueGeminiApiConversation>(),
      quote: vi.fn<typeof Gemini.getGeminiApiPricing>(),
      generationCharge: vi.fn<() => Promise<number | null>>(),
      workflow: { create: vi.fn(), get: vi.fn() },
    };
  });

vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", AI_VISIBILITY_WORKFLOW: workflow },
}));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));
vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: async (name: string) =>
    name === "AUTH_MODE" ? "local_noauth" : "test-key",
  isHostedServerAuthMode: async () => false,
}));
vi.mock("@/server/lib/openrouter", () => ({
  requireOpenRouterAccess: async () => ({ apiKey: "test-key" }),
}));
vi.mock(import("../providers/geminiApiConversation"), async (original) => ({
  ...(await original()),
  getGeminiApiPricing: quote,
  startGeminiApiConversation: first,
  continueGeminiApiConversation: second,
}));

vi.mock(
  import("../providers/openRouterConversationTransport"),
  async (original) => ({
    ...(await original()),
    getOpenRouterGenerationCharge: generationCharge,
  }),
);

const projectId = "project";
const model = "openai/gpt-6.1-terra-20261026";
const provider = "OpenAI";
const original = normalizeAiAnswer("Elige la segunda aplicación.", [
  { url: "https://example.com/first" },
]);
const explanation = normalizeAiAnswer(
  "Demuestra que la app permite entrenar sin equipo.",
  [{ url: "https://example.com/second" }],
);

const pricing = {
  promptUsdPerToken: 0.000001,
  completionUsdPerToken: 0.000002,
  searchUsdPerRequest: 0.005,
  searchAllowanceUsd: 0.015,
  firstTurnMaxUsd: 0.04,
  secondTurnMaxUsd: 0.02,
  pairMaxUsd: 0.06,
};
const firstTurn = {
  answer: original,
  model,
  provider,
  costUsd: 0.03,
  receipt: "turn-one",
  continuationContext: "private-replay",
  searchRequests: 1,
  nativeSearchUsed: true,
};
const secondTurn = {
  answer: explanation,
  model,
  provider,
  costUsd: 0.01,
  receipt: "turn-two",
  searchRequests: 0,
  nativeSearchUsed: false,
};

beforeEach(async () => {
  await testDb.seedProject();
  workflow.get.mockResolvedValue({
    status: async () => ({ status: "running" }),
  });
  quote.mockResolvedValue(pricing);
  generationCharge.mockResolvedValue(null);
  first.mockResolvedValue(firstTurn);
  second.mockResolvedValue(secondTurn);
});

const readAnswer = (observationId: string) =>
  loadAiAnswer({ projectId, observationId });
async function collectPair(runId: string, ids: string[]) {
  await collectAiConversationBatch(runId, ids);
  await collectAiConversationBatch(runId, ids);
}

async function start(count = 1) {
  const config = configuration({
    engines: ["chatgpt", "gemini", "google_ai_mode"],
    locationCode: 2724,
    languageCode: "es",
    prompts: Array.from({ length: count }, (_, n) => ({
      text: `¿Qué app sirve para entrenar en casa? ${n}`,
    })),
    geminiApiEnabled: true,
    geminiApiMaxCostUsd: 0.06 * count,
    openaiApiEnabled: true,
    openaiApiMaxCostUsd: 0.06 * count,
  });
  await repo.saveConfiguration(config);
  const input = {
    projectId,
    experiment: "openai_api" as const,
    promptIds: config.prompts.map((p) => p.id),
  };
  const { experimentRevision } = await estimateCost(input);
  const run = await runCheck(
    { ...input, experimentRevision, maxCostUsd: 3 },
    customer,
  );
  const plan = await prepareAiRun(run.id);
  return { run, plan, programIds: plan.conversationIds ?? [] };
}

it("resumes the paid pair without duplicating either turn and only publishes verified evidence", async () => {
  const { run, programIds } = await start();
  const [id] = programIds;
  await Promise.all([
    collectAiConversationBatch(run.id, programIds),
    collectAiConversationBatch(run.id, programIds),
  ]);
  expect(first).toHaveBeenCalledTimes(1);
  expect(await loadAiAnswer({ projectId, observationId: id })).toMatchObject({
    answerMarkdown: original.answerMarkdown,
    sources: original.citations,
    followup: { answerMarkdown: null, status: "pending" },
  });
  expect(
    (await getRunConversationCosts(run.id))?.usageByEngine?.[0],
  ).toMatchObject({
    confirmedSubtotalUsd: 0.03,
    confirmedChargeUsd: null,
    turns: [
      { step: 1, confirmedChargeUsd: 0.03 },
      { step: 2, confirmedChargeUsd: null },
    ],
  });
  const { conversationIds: resumedIds = [] } = await prepareAiRun(run.id);
  expect(resumedIds).toEqual([id]);
  await Promise.all([
    collectAiConversationBatch(run.id, resumedIds),
    collectAiConversationBatch(run.id, resumedIds),
  ]);
  expect(second).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ context: "private-replay" }),
  );
  expect(await loadAiAnswer({ projectId, observationId: id })).toMatchObject({
    followup: {
      answerMarkdown: explanation.answerMarkdown,
      sources: explanation.citations,
      status: "completed",
      modelVerification: {
        status: "verified",
        originalModel: model,
        followupModel: model,
      },
    },
  });
  expect((await getRunConversationCosts(run.id))?.usage).toContainEqual(
    expect.objectContaining({
      provider: "openrouter",
      confirmedUnits: 2,
      confirmedChargeUsd: 0.04,
    }),
  );
  const privateContext = await testDb.client.execute(
    "select context_json from ai_followup_operations where context_json is not null",
  );
  expect(privateContext.rows).toHaveLength(0);
});

it.each([
  { model: "google/gemini-3.8-flash", provider, status: "mismatch" },
  { model, provider: "Google Vertex", status: "mismatch" },
  { model, provider: null, status: "missing" },
])(
  "rejects unverified evidence but counts the accepted turn ($status)",
  async (identity) => {
    const { run, programIds } = await start();
    second.mockResolvedValueOnce({
      ...secondTurn,
      model: identity.model,
      provider: identity.provider,
    });
    await collectPair(run.id, programIds);
    expect(await readAnswer(programIds[0])).toMatchObject({
      answerMarkdown: original.answerMarkdown,
      followup: {
        status: "unavailable",
        answerMarkdown: null,
        sources: [],
        modelVerification: { status: identity.status },
      },
    });
    expect((await getRunConversationCosts(run.id))?.usage).toContainEqual(
      expect.objectContaining({
        provider: "openrouter",
        confirmedChargeUsd: 0.04,
      }),
    );
  },
);

it.each([
  { costUsd: null, status: "reconciliation_required" },
  { costUsd: 0.05, status: "unavailable" },
])(
  "keeps the original and does not buy a second turn outside the approved reservation ($status)",
  async ({ costUsd, status }) => {
    const { run, programIds } = await start();
    first.mockResolvedValueOnce({
      ...firstTurn,
      costUsd,
      searchRequests: 4,
    });
    await collectPair(run.id, programIds);
    expect(second).not.toHaveBeenCalled();
    expect(await readAnswer(programIds[0])).toMatchObject({
      answerMarkdown: original.answerMarkdown,
      followup: { status, answerMarkdown: null },
    });
  },
);

it.each([
  { firstCharge: 0.015164, status: "completed", dispatched: 1 },
  { firstCharge: 0.015165, status: "unavailable", dispatched: 0 },
])(
  "honors the second-turn reservation after charging $firstCharge for the first turn",
  async ({ firstCharge, status, dispatched }) => {
    quote.mockResolvedValue({
      ...pricing,
      firstTurnMaxUsd: 0.015164,
      secondTurnMaxUsd: 0.000246,
      pairMaxUsd: 0.01541,
    });
    first.mockResolvedValueOnce({ ...firstTurn, costUsd: firstCharge });
    second.mockResolvedValue({ ...secondTurn, costUsd: 0.000246 });

    const { run, programIds } = await start();
    await collectPair(run.id, programIds);

    expect(second).toHaveBeenCalledTimes(dispatched);
    const answer = await readAnswer(programIds[0]);
    expect(answer.followup?.status).toBe(status);
  },
);

it("does not redispatch a turn after OpenRouter may have accepted it", async () => {
  const { run, programIds } = await start();
  second.mockRejectedValueOnce(new ConversationProviderError("ambiguous"));
  for (let attempt = 0; attempt < 3; attempt++)
    await collectAiConversationBatch(run.id, programIds);
  expect(second).toHaveBeenCalledTimes(1);
  expect(await readAnswer(programIds[0])).toMatchObject({
    answerMarkdown: original.answerMarkdown,
    followup: { status: "reconciliation_required", answerMarkdown: null },
  });
});

it("resumes a Gemini pair already admitted before the policy changed", async () => {
  const config = configuration({
    engines: ["chatgpt"],
    locationCode: 2724,
    languageCode: "es",
    prompts: [{ text: "¿Qué app sirve para entrenar en casa?" }],
    geminiApiEnabled: true,
    geminiApiMaxCostUsd: 0.06,
  });
  await repo.saveConfiguration(config);
  const runId = crypto.randomUUID();
  const id = crypto.randomUUID();
  await repo.createRun(
    {
      id: runId,
      trackerId: config.tracker.id,
      projectId,
      trigger: "scheduled",
      locationCode: 2724,
      languageCode: "es",
      createdAt: new Date().toISOString(),
    },
    [
      {
        id,
        runId,
        promptId: config.prompts[0].id,
        engine: "gemini_api",
        branded: false,
        methodology: "openrouter",
      },
    ],
    [
      {
        observationId: id,
        prompt: "¿Por qué?",
        version: 1,
        brandName: "Test",
        brandDomain: "example.com",
        priceMicros: 60000,
        geminiApiPricingJson: JSON.stringify(pricing),
      },
    ],
  );
  const identity = {
    model: "google/gemini-3.8-flash-20260902",
    provider: "Google AI Studio",
  };
  first.mockResolvedValueOnce({ ...firstTurn, ...identity });
  second.mockResolvedValueOnce({ ...secondTurn, ...identity });
  await prepareAiRun(runId);
  await collectPair(runId, [id]);
  expect((await readAnswer(id)).followup?.status).toBe("completed");
  expect(second).toHaveBeenCalledTimes(1);
});

it("stops other paid turns when one search has already used the run budget", async () => {
  const { run, programIds } = await start(2);
  first.mockResolvedValueOnce({
    ...firstTurn,
    costUsd: 0.12,
    searchRequests: 6,
  });
  await collectPair(run.id, programIds);
  expect(second).not.toHaveBeenCalled();
  expect(await readAnswer(programIds[1])).toMatchObject({
    followup: { status: "unavailable", answerMarkdown: null },
  });
});

it("blocks the pending second turn after the pilot is disabled", async () => {
  const { run, programIds } = await start();
  await collectAiConversationBatch(run.id, programIds);
  const tracker = await repo.getTracker(projectId);
  await repo.updateTracker(tracker.id, {
    openaiApiEnabled: false,
    openaiApiMaxCostMicros: null,
  });
  await collectAiConversationBatch(run.id, programIds);
  expect(second).not.toHaveBeenCalled();
  expect(await readAnswer(programIds[0])).toMatchObject({
    answerMarkdown: original.answerMarkdown,
    followup: { status: "unavailable", answerMarkdown: null },
  });
});

it("keeps the exact charge and reports both turns of the manual experiment", async () => {
  const { run } = await start();
  const rows = await repo.getObservations([run.id]);
  const openai = rows.find((row) => row.engine === "openai_api")!;
  first.mockResolvedValueOnce({
    ...firstTurn,
    costUsd: 0.00571875,
  });
  await collectPair(run.id, [openai.id]);
  expect(await readAnswer(openai.id)).toMatchObject({
    followup: {
      modelVerification: { status: "verified" },
      turns: [
        { step: 1, chargeUsd: 0.00571875, nativeSearchUsed: true },
        { step: 2, chargeUsd: 0.01, nativeSearchUsed: false },
      ],
    },
  });
  const result = await getRunConversationCosts(run.id);
  expect(result?.usageByEngine).toContainEqual(
    expect.objectContaining({
      engine: "openai_api",
      confirmedChargeUsd: 0.01571875,
      confirmedUnits: 2,
    }),
  );
  expect(result?.geminiApi).toBeUndefined();
});

it("reconciles a late first receipt and reserves the second turn once", async () => {
  first.mockResolvedValueOnce({ ...firstTurn, costUsd: null });
  generationCharge.mockResolvedValueOnce(0.00571875);
  const { run, programIds } = await start();
  await collectPair(run.id, programIds);
  expect(second).toHaveBeenCalledTimes(1);
  expect(
    (await getRunConversationCosts(run.id))?.usageByEngine?.[0],
  ).toMatchObject({
    engine: "openai_api",
    confirmedChargeUsd: 0.01571875,
  });
});
