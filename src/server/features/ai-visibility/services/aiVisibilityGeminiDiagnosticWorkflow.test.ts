import type { WorkflowStep } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import { ConversationProviderError } from "../providers/conversationProviders";
import {
  continueGeminiApiConversation,
  startGeminiApiConversation,
} from "../providers/geminiApiConversation";
import { normalizeAiAnswer } from "../providers/dataforseoEvidence";
import { runGeminiDiagnostic } from "./aiVisibilityGeminiDiagnosticWorkflow";

vi.mock("@/db", () => ({ withPgClient: (fn: () => unknown) => fn() }));
vi.mock("./aiVisibilityGeminiApiConfig", () => ({
  getGeminiApiAccess: async () => ({ access: { apiKey: "fixture" } }),
}));
vi.mock(import("../providers/geminiApiConversation"), async (original) => ({
  ...(await original()),
  startGeminiApiConversation: vi.fn(),
  continueGeminiApiConversation: vi.fn(),
}));

const first = vi.mocked(startGeminiApiConversation);
const second = vi.mocked(continueGeminiApiConversation);
const input = {
  projectPrompt: "¿Qué aplicaciones registran progreso?",
  projectFollowup: "Explica qué evidencia faltó sobre esta marca.",
  locationCode: 2724,
  languageCode: "es",
  price: {
    promptUsdPerToken: 0.000001,
    completionUsdPerToken: 0.000002,
    searchUsdPerRequest: 0.014,
    searchAllowanceUsd: 0,
    firstTurnMaxUsd: 0.04,
    secondTurnMaxUsd: 0.02,
    pairMaxUsd: 0.06,
  },
  maxCostUsd: 0.25,
};
const canary = "GEM792K8Q4ZA";
const reply = {
  answer: normalizeAiAnswer(canary, []),
  model: "google/gemini-3.8-flash-20260902",
  provider: "Google AI Studio",
  costUsd: 0.01,
  receipt: "private-receipt",
  searchRequests: 0,
};
const firstReply = { ...reply, continuationContext: "private-replay" };

beforeEach(() => {
  first.mockResolvedValue(firstReply);
  second.mockResolvedValue(reply);
});

function run(maxCostUsd = input.maxCostUsd) {
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- the test only implements the Workflows step.do boundary
  const steps = {
    do: async (
      _name: string,
      config: { retries: { limit: number } },
      fn: () => Promise<unknown>,
    ) => {
      expect(config.retries.limit).toBe(0);
      return fn();
    },
  } as unknown as WorkflowStep;
  return runGeminiDiagnostic({ ...input, maxCostUsd }, steps);
}

it("checks two real-provider pairs without search and returns verified evidence and cost", async () => {
  second.mockResolvedValueOnce(reply).mockResolvedValueOnce({
    ...reply,
    provider: "google-ai-studio",
    answer: normalizeAiAnswer("Publica precios y una demostración.", []),
  });
  const result = await run();

  expect(result).toMatchObject({
    estimatedCostUsd: 0.12,
    confirmedCostUsd: 0.04,
    costComplete: true,
    cases: [
      { kind: "synthetic", status: "verified", canaryMatched: true },
      {
        kind: "project",
        status: "verified",
        explanation: "Publica precios y una demostración.",
        first: { model: reply.model, provider: reply.provider, costUsd: 0.01 },
        second: {
          model: reply.model,
          provider: "google-ai-studio",
          costUsd: 0.01,
        },
      },
    ],
  });
  expect(first).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      prompt: input.projectPrompt,
      nativeSearch: false,
    }),
  );
  expect(second).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      prompt: input.projectFollowup,
      context: "private-replay",
    }),
  );
  expect(JSON.stringify(result)).not.toMatch(/private-(receipt|replay)/);
});

it("stops the batch if a charge is unknown and preserves the initial answer", async () => {
  first.mockResolvedValueOnce({ ...firstReply, costUsd: null });
  expect(await run()).toMatchObject({
    costComplete: false,
    cases: [
      {
        kind: "synthetic",
        first: { text: canary, costUsd: null },
        second: null,
      },
      { kind: "project", status: "skipped" },
    ],
  });
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).not.toHaveBeenCalled();
});

it("stops the batch when OpenRouter may have accepted the first request", async () => {
  first.mockRejectedValueOnce(new ConversationProviderError("ambiguous"));

  expect(await run()).toMatchObject({
    costComplete: false,
    cases: [
      { kind: "synthetic", status: "failed" },
      { kind: "project", status: "skipped" },
    ],
  });
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).not.toHaveBeenCalled();
});

it("withholds the explanation when the second model identity differs", async () => {
  second.mockResolvedValueOnce(reply).mockResolvedValueOnce({
    ...reply,
    model: "google/gemini-3.8-flash",
  });
  const result = await run();
  expect(result.cases[1]).toMatchObject({
    status: "unverified",
    explanation: null,
    first: { text: canary },
    second: { model: "google/gemini-3.8-flash" },
  });
});

it("does not start a batch whose estimate exceeds the authorization", async () => {
  const result = await run(0.11);
  expect(result.cases.map(({ status }) => status)).toEqual([
    "skipped",
    "skipped",
  ]);
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
});

it("stops after the first turn exceeds its reservation, even when total funds remain", async () => {
  first.mockResolvedValueOnce({ ...firstReply, costUsd: 0.045 });
  const result = await run();
  expect(result).toMatchObject({
    confirmedCostUsd: 0.045,
    costComplete: true,
    cases: [
      { kind: "synthetic", first: { text: canary }, second: null },
      { kind: "project", status: "skipped" },
    ],
  });
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).not.toHaveBeenCalled();
});
