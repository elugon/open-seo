import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import type { getGeminiApiPricing } from "../providers/geminiApiConversation";
import { estimateCost } from "./aiVisibilityCost";
import { saveTracker } from "./aiVisibilitySetup";
import { configuration } from "./aiVisibilityTestFixtures";

const { testDb, pricing } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } = await import("../aiVisibilityTestDb");
  return {
    testDb: await createAiVisibilityTestDb(),
    pricing: vi.fn<typeof getGeminiApiPricing>(),
  };
});

vi.mock("cloudflare:workers", () => ({ env: { DATABASE_PROVIDER: "d1" } }));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));
vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: async () => "local_noauth",
  isHostedServerAuthMode: async () => false,
}));
vi.mock("@/server/lib/openrouter", () => ({
  requireOpenRouterAccess: async () => ({ apiKey: "test-key" }),
}));
vi.mock(import("../providers/geminiApiConversation"), async (original) => ({
  ...(await original()),
  getGeminiApiPricing: pricing,
}));

const projectId = "project";
const pilot = { geminiApiEnabled: true };

beforeEach(async () => {
  await testDb.seedProject();
  await repo.saveConfiguration(
    configuration({
      locationCode: 2724,
      languageCode: "es",
      engines: ["chatgpt", "gemini", "google_ai_mode"],
      prompts: Array.from({ length: 25 }, (_, index) => ({
        text: `¿Qué herramienta me ayuda con el entrenamiento ${index + 1}?`,
      })),
    }),
  );
  pricing.mockResolvedValue({
    promptUsdPerToken: 0.00000075,
    completionUsdPerToken: 0.00000375,
    searchUsdPerRequest: 0.014,
    searchAllowanceUsd: 0.042,
    firstTurnMaxUsd: 0.05,
    secondTurnMaxUsd: 0.015,
    pairMaxUsd: 0.065,
  });
});

describe("Gemini API pricing and opt-in", () => {
  it("quotes the web tracker and Gemini API separately and requires an independent approval", async () => {
    const estimate = await estimateCost({ projectId, patch: pilot });
    expect(estimate).toMatchObject({
      observations: 100,
      followupCount: 25,
      costUsd: 1.715,
      runNowCostUsd: 1.925,
      costCredits: 0,
      geminiApi: {
        ready: true,
        observations: 25,
        pairUsd: 0.065,
        estimatedUsd: 1.625,
        searchUsd: 1.05,
        legacyScheduledUsd: 0.09,
        legacyManualUsd: 0.3,
      },
    });
    await expect(
      saveTracker({ projectId, ...pilot, geminiApiMaxCostUsd: 1.624999 }),
    ).rejects.toMatchObject({ reason: "GEMINI_API_COST_LIMIT_EXCEEDED" });
    expect((await repo.getTracker(projectId))?.geminiApiEnabled).toBe(false);

    const saved = await saveTracker({
      projectId,
      ...pilot,
      geminiApiMaxCostUsd: 1.625,
    });
    expect(saved.state.tracker).toMatchObject({
      geminiApiEnabled: true,
      geminiApiMaxCostUsd: 1.625,
    });
  });

  it("permits reducing an approved pilot during a pricing outage", async () => {
    const { state } = await saveTracker({
      projectId,
      ...pilot,
      geminiApiMaxCostUsd: 1.625,
    });
    const [prompt] = state.prompts;
    pricing.mockResolvedValue(null);
    const patch = { archivePromptIds: [prompt.id] };
    const proposal = await estimateCost({ projectId, patch });
    expect(proposal.geminiApi).toMatchObject({
      ready: false,
      approvalRequired: false,
      observations: 24,
    });
    const saved = await saveTracker({ projectId, ...patch });
    expect(
      saved.state.prompts.find(({ id }) => id === prompt.id)?.archived,
    ).toBe(true);
    await expect(
      saveTracker({
        projectId,
        prompts: [{ text: "¿Una pregunta nueva?" }],
      }),
    ).rejects.toMatchObject({ reason: "PROVIDER_NOT_CONFIGURED" });
  });

  it("leaves an unavailable Gemini charge unknown and keeps the web subtotal", async () => {
    pricing.mockResolvedValue(null);
    const estimate = await estimateCost({ projectId, patch: pilot });
    expect(estimate).toMatchObject({
      observations: 100,
      costUsd: 0.09,
      followupsReady: false,
      geminiApi: {
        ready: false,
        estimatedUsd: null,
        searchUsd: null,
      },
    });
    expect(estimate.providerBreakdown?.map(({ provider }) => provider)).toEqual(
      ["dataforseo", "dataforseo", "dataforseo"],
    );
  });
});
