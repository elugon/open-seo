import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireOpenRouterAccess } from "@/server/lib/openrouter";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import type { getGeminiApiPricing } from "../providers/geminiApiConversation";
import { estimateCost } from "./aiVisibilityCost";
import { saveTracker } from "./aiVisibilitySetup";
import { getTracker } from "./aiVisibilityState";
import { prepareAiRun } from "./aiVisibilityCollection";
import { runCheck, startRun } from "./aiVisibilityRuns";
import { configuration, customer } from "./aiVisibilityTestFixtures";

const { testDb, pricing } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } = await import("../aiVisibilityTestDb");
  return {
    testDb: await createAiVisibilityTestDb(),
    pricing: vi.fn<typeof getGeminiApiPricing>(),
  };
});

vi.mock("cloudflare:workers", () => ({
  env: {
    DATABASE_PROVIDER: "d1",
    AI_VISIBILITY_WORKFLOW: {
      create: vi.fn(),
      get: async () => ({ status: async () => ({ status: "running" }) }),
    },
  },
}));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));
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
const permission = { openaiApiEnabled: true };
const approved = { projectId, ...permission, openaiApiMaxCostUsd: 1.625 };
const experiment = { projectId, experiment: "openai_api" as const };
async function seedGeminiPermission() {
  const tracker = await repo.getTracker(projectId);
  await repo.updateTracker(tracker.id, {
    geminiApiEnabled: true,
    geminiApiMaxCostMicros: 2_000_000,
  });
}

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

it.each(["manual", "baseline", "scheduled"] as const)(
  "collects only web for %s despite both legacy permissions",
  async (trigger) => {
    await seedGeminiPermission();
    const tracker = await repo.getTracker(projectId);
    await repo.updateTracker(tracker.id, {
      openaiApiEnabled: true,
      openaiApiMaxCostMicros: 1_625_000,
    });
    const config = await repo.getConfiguration(projectId);
    if (!config) throw new Error("Missing tracker fixture");
    const run =
      trigger === "manual"
        ? await runCheck({ projectId, maxCostUsd: 0.3 }, customer)
        : await startRun(config, trigger, customer);
    const plan = await prepareAiRun(run.id);
    expect(run.expected).toBe(75);
    expect(plan.conversationIds ?? []).toHaveLength(0);
    expect(pricing).not.toHaveBeenCalled();
    expect(plan.live).toBe(trigger !== "scheduled");
    const rows = await repo.getObservations([run.id]);
    expect(new Set(rows.map((r) => r.engine))).toEqual(
      new Set(["chatgpt", "gemini", "google_ai_mode"]),
    );
  },
);

describe("Manual OpenAI API pricing and opt-in", () => {
  it("prices permission independently of web checks and enforces the exact ceiling", async () => {
    const estimate = await estimateCost({ projectId, patch: permission });
    expect(estimate).toMatchObject({
      observations: 75,
      followupCount: 0,
      costUsd: 0.09,
      runNowCostUsd: 0.3,
      costCredits: 0,
      openaiApi: {
        ready: true,
        approvalRequired: true,
        observations: 25,
        pairUsd: 0.065,
        estimatedUsd: 1.625,
        searchUsd: 1.05,
        legacyScheduledUsd: 0.09,
        legacyManualUsd: 0.3,
      },
    });
    for (const cap of [undefined, 1.624999]) {
      await expect(
        saveTracker({ ...approved, openaiApiMaxCostUsd: cap }),
      ).rejects.toMatchObject({ reason: "OPENAI_API_COST_LIMIT_EXCEEDED" });
    }
    expect((await repo.getTracker(projectId)).openaiApiEnabled).toBe(false);
    const saved = await saveTracker(approved);
    expect(saved.state.tracker).toMatchObject({
      openaiApiEnabled: true,
      openaiApiMaxCostUsd: 1.625,
    });
    const proposal = await estimateCost({
      ...experiment,
      promptIds: saved.state.prompts.map((p) => p.id),
    });
    expect(proposal).toMatchObject({
      observations: 100,
      followupCount: 25,
      costUsd: 0.09,
      runNowCostUsd: 1.925,
      monthlyCostUsd: estimate.monthlyCostUsd,
      openaiApi: { ready: true, approvalRequired: false, estimatedUsd: 1.625 },
    });
    expect(proposal.providerBreakdown?.at(-1)).toMatchObject({
      engine: "openai_api",
      units: 50,
      scheduledUsd: 0,
      manualUsd: 1.625,
    });
  });

  it("keeps web estimates and edits independent of legacy permissions and pricing outages", async () => {
    await seedGeminiPermission();
    await saveTracker(approved);
    pricing.mockResolvedValue(null);
    const unchanged = {
      openaiApiEnabled: true,
      openaiApiMaxCostUsd: 1.625,
      geminiApiEnabled: true,
      geminiApiMaxCostUsd: 2,
    };
    const patch = { ...unchanged, prompts: [{ text: "¿Una pregunta nueva?" }] };
    expect(await estimateCost({ projectId })).toMatchObject({
      observations: 75,
      runNowCostUsd: 0.3,
    });
    expect(await estimateCost({ projectId, patch })).toMatchObject({
      observations: 78,
      runNowCostUsd: 0.312,
    });
    const saved = await saveTracker({ projectId, ...patch });
    expect(saved.state.tracker).toMatchObject(unchanged);
    const disabled = await saveTracker({
      projectId,
      openaiApiEnabled: false,
      geminiApiEnabled: false,
    });
    expect(disabled.state.tracker).toMatchObject({
      geminiApiEnabled: false,
      openaiApiEnabled: false,
    });
    expect(pricing).toHaveBeenCalledTimes(1);
  });

  it("never enables or extends Gemini API", async () => {
    const input = { projectId, geminiApiEnabled: true, geminiApiMaxCostUsd: 3 };
    await expect(saveTracker(input)).rejects.toMatchObject({
      reason: "PROVIDER_NOT_CONFIGURED",
    });
    await seedGeminiPermission();
    await expect(saveTracker(input)).rejects.toMatchObject({
      reason: "PROVIDER_NOT_CONFIGURED",
    });
    expect(pricing).not.toHaveBeenCalled();
  });

  it("requires saved permission and a selection of active prompts for a manual quote", async () => {
    const promptIds = (await getTracker({ projectId })).prompts
      .slice(0, 1)
      .map((p) => p.id);
    await expect(
      estimateCost({ ...experiment, promptIds }),
    ).rejects.toMatchObject({ reason: "PROVIDER_NOT_CONFIGURED" });
    await saveTracker(approved);
    await expect(estimateCost(experiment)).rejects.toMatchObject({
      reason: "INVALID_PROMPT_SELECTION",
    });
    await expect(
      estimateCost({ ...experiment, promptIds, patch: permission }),
    ).rejects.toMatchObject({ reason: "INVALID_PROMPT_SELECTION" });
    await saveTracker({ projectId, archivePromptIds: promptIds });
    await expect(
      estimateCost({ ...experiment, promptIds }),
    ).rejects.toMatchObject({ reason: "INVALID_PROMPT_SELECTION" });
  });

  it("shows a separate unpriced experiment without treating the web subtotal as approval", async () => {
    const { state } = await saveTracker(approved);
    const promptIds = [state.prompts[0].id];
    expect(await estimateCost({ ...experiment, promptIds })).toMatchObject({
      observations: 4,
      followupCount: 1,
      costUsd: 0.09,
      monthlyCostUsd: (await estimateCost({ projectId })).monthlyCostUsd,
      runNowCostUsd: 0.077,
      openaiApi: { estimatedUsd: 0.065, approvalRequired: false },
    });
    pricing.mockResolvedValue(null);
    const estimate = await estimateCost({ ...experiment, promptIds });
    expect(estimate).toMatchObject({
      observations: 4,
      runNowCostUsd: 0.012,
      followupsReady: false,
      openaiApi: { ready: false, estimatedUsd: null, searchUsd: null },
    });
    expect(estimate.providerBreakdown?.map(({ provider }) => provider)).toEqual(
      ["dataforseo", "dataforseo", "dataforseo"],
    );
  });

  it("can request a new permission quote after the active prompt count increases", async () => {
    await saveTracker(approved);
    const { state } = await saveTracker({
      projectId,
      prompts: [{ text: "¿Una pregunta nueva?" }],
    });
    const promptIds = state.prompts.map((p) => p.id);
    const over = await estimateCost({ ...experiment, promptIds });
    expect(over.openaiApi).toMatchObject({
      estimatedUsd: 1.69,
      approvalRequired: true,
    });
    const renewal = await estimateCost({ projectId, patch: permission });
    expect(renewal.openaiApi).toMatchObject({
      estimatedUsd: 1.69,
      approvalRequired: true,
    });
    await saveTracker({ ...approved, openaiApiMaxCostUsd: 1.69 });
    expect(
      (await estimateCost({ ...experiment, promptIds })).openaiApi
        ?.approvalRequired,
    ).toBe(false);
  });

  it("refuses a stale experiment after an equally priced change of engines", async () => {
    const { state } = await saveTracker(approved);
    const selection = { ...experiment, promptIds: [state.prompts[0].id] };
    const { experimentRevision, runNowCostUsd } = await estimateCost(selection);
    expect(experimentRevision).toBeTruthy();
    await saveTracker({
      projectId,
      engines: ["chatgpt", "gemini", "google_ai_overview"],
    });
    expect((await estimateCost(selection)).runNowCostUsd).toBe(runNowCostUsd);
    await expect(
      runCheck(
        { ...selection, experimentRevision, maxCostUsd: runNowCostUsd },
        customer,
      ),
    ).rejects.toMatchObject({ reason: "CONFLICT" });
    expect(
      await repo.getActiveRun((await repo.getTracker(projectId)).id),
    ).toBeFalsy();
  });

  it("refuses a changed follow-up target before repricing", async () => {
    const { state } = await saveTracker(approved);
    const selection = { ...experiment, promptIds: [state.prompts[0].id] };
    const { experimentRevision, runNowCostUsd } = await estimateCost(selection);
    await testDb.client.execute(
      "UPDATE projects SET domain = 'changed.test' WHERE id = 'project'",
    );
    const calls = pricing.mock.calls.length;
    await expect(
      runCheck(
        { ...selection, experimentRevision, maxCostUsd: runNowCostUsd },
        customer,
      ),
    ).rejects.toMatchObject({ reason: "CONFLICT" });
    expect(pricing).toHaveBeenCalledTimes(calls);
  });

  it("enforces both the manual and saved ceilings before creating work", async () => {
    const { state } = await saveTracker(approved);
    const selection = { ...experiment, promptIds: [state.prompts[0].id] };
    const { experimentRevision } = await estimateCost(selection);
    const input = {
      ...selection,
      experimentRevision,
      maxCostUsd: 0.076999,
    };
    await expect(runCheck(input, customer)).rejects.toMatchObject({
      reason: "COST_LIMIT_EXCEEDED",
    });
    const tracker = await repo.getTracker(projectId);
    await repo.updateTracker(tracker.id, { openaiApiMaxCostMicros: 64999 });
    await expect(
      runCheck({ ...input, maxCostUsd: 0.077 }, customer),
    ).rejects.toMatchObject({ reason: "OPENAI_API_COST_LIMIT_EXCEEDED" });
    expect(await repo.getActiveRun(tracker.id)).toBeFalsy();
  });

  it("does not start an experiment when permission was revoked during the quote", async () => {
    const { state } = await saveTracker(approved);
    const selection = { ...experiment, promptIds: [state.prompts[0].id] };
    const { experimentRevision } = await estimateCost(selection);
    const price = pricing.getMockImplementation();
    if (!price) throw new Error("Missing pricing fixture");
    pricing.mockImplementationOnce(async (...args) => {
      await saveTracker({ projectId, openaiApiEnabled: false });
      return price(...args);
    });
    await expect(
      runCheck(
        { ...selection, experimentRevision, maxCostUsd: 0.077 },
        customer,
      ),
    ).rejects.toMatchObject({ reason: "CONFLICT" });
    expect(
      await repo.getActiveRun((await repo.getTracker(projectId)).id),
    ).toBeFalsy();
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
  it("preserves a concurrent Gemini revocation while approving OpenAI", async () => {
    await seedGeminiPermission();
    const price = pricing.getMockImplementation();
    if (!price) throw new Error("Missing pricing fixture");
    pricing.mockImplementationOnce(async (...args) => {
      await saveTracker({ projectId, geminiApiEnabled: false });
      return price(...args);
    });
    const saved = await saveTracker(approved);
    expect(saved.state.tracker).toMatchObject({
      geminiApiEnabled: false,
      geminiApiMaxCostUsd: null,
      openaiApiEnabled: true,
      openaiApiMaxCostUsd: 1.625,
    });
    expect(pricing.mock.calls.map(([, options]) => options?.engine)).toEqual([
      "openai_api",
      "openai_api",
    ]);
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
