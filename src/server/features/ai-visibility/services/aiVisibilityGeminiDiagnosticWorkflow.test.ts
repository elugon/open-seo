import type { WorkflowStep } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import { ConversationProviderError } from "../providers/conversationProviderError";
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
  nativeSearchUsed: false,
};
const firstReply = {
  ...reply,
  continuationContext: "private-replay",
};

beforeEach(() => {
  first.mockResolvedValue(firstReply);
  second.mockResolvedValue(reply);
});

function run(
  maxCostUsd = input.maxCostUsd,
  projectPrice?: typeof input.price,
  engine: "gemini_api" | "openai_api" = "gemini_api",
) {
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
  return runGeminiDiagnostic(
    {
      ...input,
      maxCostUsd,
      ...(projectPrice ? { engine, projectPrice } : {}),
    },
    steps,
  );
}

const withSearchPrice = {
  ...input.price,
  searchAllowanceUsd: 0.014,
  firstTurnMaxUsd: 0.054,
  pairMaxUsd: 0.074,
};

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

it("requires first-turn native search and citations in the representative case", async () => {
  const openAiReply = {
    ...firstReply,
    model: "openai/gpt-6.1-terra-20261026",
    provider: "OpenAI",
  };
  const searchAnswer = normalizeAiAnswer("Example with a source", [
    { url: "https://example.test/guide", title: "Guide" },
  ]);
  first.mockResolvedValueOnce(openAiReply).mockResolvedValueOnce({
    ...openAiReply,
    answer: searchAnswer,
    nativeSearchUsed: true,
    searchRequests: 1,
  });
  second.mockResolvedValueOnce(openAiReply).mockResolvedValueOnce({
    ...openAiReply,
    answer: normalizeAiAnswer("La página de ejemplo aporta evidencia.", []),
  });
  const result = await run(0.25, withSearchPrice, "openai_api");
  expect(result).toMatchObject({
    estimatedCostUsd: 0.134,
    cases: [
      { kind: "synthetic", status: "verified" },
      {
        kind: "project",
        status: "verified",
        nativeSearchRequired: true,
        first: { nativeSearchUsed: true, sources: searchAnswer.citations },
        second: { model: openAiReply.model, nativeSearchUsed: false },
      },
    ],
  });
});

it("preserves the answer and charge without making a continuation when native search is unattested", async () => {
  const result = await run(0.25, withSearchPrice);
  expect(result.cases[1]).toMatchObject({
    status: "unverified",
    first: { text: canary, costUsd: 0.01 },
    explanation: null,
    second: null,
  });
  expect(second).toHaveBeenCalledTimes(1);
});

it.each([
  {
    nativeSearchUsed: true,
    continuationContext: "private-replay",
    continuationIssue: undefined,
    reason:
      "OpenRouter reported native search but returned no citation annotations.",
  },
  {
    nativeSearchUsed: true,
    continuationContext: undefined,
    continuationIssue: "OpenRouter did not complete the first response.",
    reason: "OpenRouter did not complete the first response.",
  },
])(
  "reports why the representative conversation cannot continue: $reason",
  async ({ reason, ...evidence }) => {
    first.mockResolvedValueOnce(firstReply).mockResolvedValueOnce({
      ...firstReply,
      ...evidence,
    });
    const result = await run(0.25, withSearchPrice);
    expect(result.cases[1]).toMatchObject({
      status: "unverified",
      reason,
      first: { text: canary, costUsd: 0.01 },
      second: null,
    });
    expect(second).toHaveBeenCalledTimes(1);
  },
);

it("withholds a synthetic explanation that failed to recall the first turn", async () => {
  second.mockResolvedValueOnce({
    ...reply,
    answer: normalizeAiAnswer("No recuerdo el identificador.", []),
  });
  expect((await run()).cases[0]).toMatchObject({
    status: "unverified",
    canaryMatched: false,
    explanation: null,
    second: { costUsd: 0.01 },
  });
});

it("reports an incomplete representative explanation with its confirmed charge", async () => {
  const reason =
    "OpenRouter reached the output token limit before completing the explanation.";
  first.mockResolvedValueOnce(firstReply).mockResolvedValueOnce({
    ...firstReply,
    nativeSearchUsed: true,
    answer: normalizeAiAnswer("Example with a source", [
      { url: "https://example.test/guide" },
    ]),
  });
  second.mockResolvedValueOnce(reply).mockResolvedValueOnce({
    ...reply,
    answer: normalizeAiAnswer(null, []),
    continuationIssue: reason,
  });
  expect((await run(0.25, withSearchPrice)).cases[1]).toMatchObject({
    status: "unverified",
    reason,
    explanation: null,
    second: { costUsd: 0.01 },
  });
});

it("records the charge and stops after unexpected native search in the synthetic continuation", async () => {
  second.mockResolvedValueOnce({
    ...reply,
    nativeSearchUsed: true,
    searchRequests: 0,
  });

  expect(await run()).toMatchObject({
    confirmedCostUsd: 0.02,
    costComplete: true,
    cases: [
      {
        kind: "synthetic",
        status: "unverified",
        reason: "OpenRouter reported unexpected search usage.",
        second: { costUsd: 0.01 },
        explanation: null,
      },
      { kind: "project", status: "skipped", first: null },
    ],
  });
  expect(first).toHaveBeenCalledTimes(1);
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
