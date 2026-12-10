import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireOpenRouterAccess } from "@/server/lib/openrouter";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import type { getGeminiApiPricing } from "../providers/geminiApiConversation";
import { estimateCost } from "./aiVisibilityCost";
import { saveTracker } from "./aiVisibilitySetup";
import { getTracker } from "./aiVisibilityState";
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
  requireOpenRouterAccess: vi.fn(),
}));
vi.mock(import("../providers/geminiApiConversation"), async (original) => ({
  ...(await original()),
  getGeminiApiPricing: pricing,
}));

const projectId = "project";
const pilot = { geminiApiEnabled: true };

beforeEach(async () => {
  vi.mocked(requireOpenRouterAccess).mockResolvedValue({ apiKey: "test-key" });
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

  it("uses each series' own approved limit when saving OpenAI API", async () => {
    await saveTracker({ projectId, ...pilot, geminiApiMaxCostUsd: 2 });
    const openai = { projectId, openaiApiEnabled: true };

    await expect(
      saveTracker({ ...openai, openaiApiMaxCostUsd: 1.624999 }),
    ).rejects.toMatchObject({ reason: "OPENAI_API_COST_LIMIT_EXCEEDED" });
    expect(await repo.getTracker(projectId)).toMatchObject({
      openaiApiEnabled: false,
      openaiApiMaxCostMicros: null,
    });

    const saved = await saveTracker({ ...openai, openaiApiMaxCostUsd: 1.625 });
    expect(saved.state.tracker).toMatchObject({
      geminiApiEnabled: true,
      geminiApiMaxCostUsd: 2,
      openaiApiEnabled: true,
      openaiApiMaxCostUsd: 1.625,
    });
  });

  it("names the requested API series when the shared connection is unavailable", async () => {
    vi.mocked(requireOpenRouterAccess).mockRejectedValue(
      new Error("Missing key"),
    );
    const state = await getTracker({ projectId });
    const quote = await estimateCost({
      projectId,
      patch: { openaiApiEnabled: true },
    });

    const openaiUnavailable = {
      reason:
        "Configure the existing OpenRouter connection to enable OpenAI API.",
    };
    expect(state.geminiApiAvailability?.reason).toContain("Gemini API");
    expect(state.openaiApiAvailability).toMatchObject(openaiUnavailable);
    expect(quote.openaiApi).toMatchObject(openaiUnavailable);
  });
  it("reapplies a Gemini change after OpenAI is revoked during pricing", async () => {
    await saveTracker({
      projectId,
      openaiApiEnabled: true,
      openaiApiMaxCostUsd: 2,
    });
    const price = pricing.getMockImplementation();
    if (!price) throw new Error("Missing pricing fixture");
    const callsBefore = pricing.mock.calls.length;
    pricing.mockImplementationOnce(async (...args) => {
      await saveTracker({ projectId, openaiApiEnabled: false });
      return price(...args);
    });

    const saved = await saveTracker({
      projectId,
      ...pilot,
      geminiApiMaxCostUsd: 2,
    });

    expect(saved.state.tracker).toMatchObject({
      geminiApiEnabled: true,
      geminiApiMaxCostUsd: 2,
      openaiApiEnabled: false,
      openaiApiMaxCostUsd: null,
    });
    expect(
      pricing.mock.calls
        .slice(callsBefore)
        .map(([, options]) => options?.engine),
    ).toEqual(["gemini_api", "openai_api", "gemini_api"]);
  });

  it("keeps a revocation made between the final read and write", async () => {
    await saveTracker({
      projectId,
      openaiApiEnabled: true,
      openaiApiMaxCostUsd: 2,
    });
    const before = await repo.getConfiguration(projectId);
    if (!before) throw new Error("Missing tracker fixture");
    const next = structuredClone(before);
    next.tracker.geminiApiEnabled = true;
    next.tracker.geminiApiMaxCostMicros = 2_000_000;
    await saveTracker({ projectId, openaiApiEnabled: false });
    await repo.saveConfiguration(next, before);

    expect(await repo.getTracker(projectId)).toMatchObject({
      geminiApiEnabled: true,
      geminiApiMaxCostMicros: 2_000_000,
      openaiApiEnabled: false,
      openaiApiMaxCostMicros: null,
    });
  });
});
