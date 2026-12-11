import { beforeEach, expect, it, vi } from "vitest";
import {
  geminiDiagnosticTool,
  openRouterDiagnosticTool,
} from "./gemini-diagnostic";
import { makeToolContext, textContent } from "./tool-test-support";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  configuration: vi.fn(),
  access: vi.fn(),
  pricing: vi.fn(),
  create: vi.fn<(options: { params: unknown }) => Promise<unknown>>(),
  get: vi.fn(),
}));
vi.mock("cloudflare:workers", () => ({
  env: { AI_VISIBILITY_WORKFLOW: { get: mocks.get, create: mocks.create } },
}));
vi.mock("@/server/features/projects/services/ProjectService", () => ({
  ProjectService: { getProjectForOrganization: mocks.authorize },
}));
vi.mock(
  "@/server/features/ai-visibility/services/aiVisibilityMutation",
  () => ({
    requireConfiguration: mocks.configuration,
  }),
);
vi.mock(
  "@/server/features/ai-visibility/services/aiVisibilityGeminiApiConfig",
  () => ({
    getGeminiApiAccess: mocks.access,
  }),
);
vi.mock(
  import("@/server/features/ai-visibility/providers/geminiApiConversation"),
  async (original) => ({
    ...(await original()),
    getGeminiApiPricing: mocks.pricing,
  }),
);

const projectId = "00000000-0000-4000-8000-000000000001";
const promptId = "00000000-0000-4000-8000-000000000002";
const now = Date.now().toString(16).padStart(12, "0");
const requestId = `${now.slice(0, 8)}-${now.slice(8)}-7000-8000-000000000002`;
const args = { projectId, requestId, start: { promptId, maxCostUsd: 0.25 } };
const prompt = "¿Qué aplicaciones recomiendas para entrenar en casa?";
const cost = 0.04;

beforeEach(() => {
  mocks.authorize.mockResolvedValue({
    id: projectId,
    domain: "example.test",
    name: "Example",
    brandName: null,
  });
  mocks.configuration.mockResolvedValue({
    tracker: {
      locationCode: 2724,
      languageCode: "es",
      geminiApiEnabled: false,
    },
    prompts: [{ id: promptId, text: prompt, paused: false, archived: false }],
  });
  mocks.access.mockResolvedValue({ access: { apiKey: "fixture" } });
  mocks.pricing.mockResolvedValue({ pairMaxUsd: cost });
  mocks.get.mockRejectedValue(new Error("instance not found"));
  mocks.create.mockResolvedValue({});
});

it("starts an approved two-case diagnostic with the saved prompt while the pilot is off", async () => {
  const result = await geminiDiagnosticTool.handler(args, makeToolContext());
  expect(result.structuredContent).toMatchObject({
    status: "queued",
    requestId,
  });
  expect(mocks.pricing).toHaveBeenCalledWith(
    { apiKey: "fixture" },
    { nativeSearch: false },
  );
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.create.mock.lastCall?.[0].params).toMatchObject({
    geminiDiagnostic: { projectPrompt: prompt, maxCostUsd: 0.25 },
  });
});

it("refuses an updated estimate above the total approved budget", async () => {
  await expect(
    geminiDiagnosticTool.handler(
      { ...args, start: { promptId, maxCostUsd: 0.07 } },
      makeToolContext(),
    ),
  ).rejects.toThrow(/budget/i);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("quotes both OpenAI cases without creating a workflow", async () => {
  mocks.pricing
    .mockResolvedValueOnce({ pairMaxUsd: 0.03 })
    .mockResolvedValueOnce({
      pairMaxUsd: 0.05,
      searchAllowanceUsd: 0.02,
      representativeDiagnostic: "openai_65536",
    });
  const result = await openRouterDiagnosticTool.handler(
    {
      projectId,
      requestId,
      engine: "openai_api",
      quotePromptId: promptId,
    },
    makeToolContext(),
  );
  expect(result.structuredContent).toMatchObject({
    status: "quoted",
    estimatedCostUsd: 0.08,
    projectSearchAllowanceUsd: 0.02,
    projectContinuationLimits: { replayBytes: 65_536, outputTokens: 2_048 },
  });
  expect(textContent(result)).toContain('"projectSearchAllowanceUsd":0.02');
  expect(JSON.parse(textContent(result))).toMatchObject({
    projectContinuationLimits: { replayBytes: 65_536, outputTokens: 2_048 },
  });
  expect(mocks.pricing).toHaveBeenNthCalledWith(
    1,
    { apiKey: "fixture" },
    {
      engine: "openai_api",
      nativeSearch: false,
    },
  );
  expect(mocks.pricing).toHaveBeenNthCalledWith(
    2,
    { apiKey: "fixture" },
    {
      engine: "openai_api",
      representativeDiagnostic: true,
    },
  );
  expect(mocks.create).not.toHaveBeenCalled();
});

it("reuses the legacy Gemini workflow identity", async () => {
  mocks.get.mockResolvedValue({
    status: async () => ({
      status: "complete",
      output: {
        estimatedCostUsd: 0.06,
        confirmedCostUsd: 0.01,
        costComplete: true,
        cases: [],
      },
    }),
  });
  await geminiDiagnosticTool.handler(
    { projectId, requestId },
    makeToolContext(),
  );
  const replay = await openRouterDiagnosticTool.handler(
    { ...args, engine: "gemini_api" },
    makeToolContext(),
  );
  expect(replay.structuredContent).toMatchObject({
    status: "failed",
    message:
      "This request ID belongs to another Gemini diagnostic mode. Read it with the original tool.",
  });
  expect(mocks.get.mock.calls).toHaveLength(2);
  expect(mocks.get.mock.calls[0]).toEqual(mocks.get.mock.calls[1]);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("returns a previous attempt in text and structured data without billing again", async () => {
  const identity = {
    model: "gemini-fixture",
    provider: "Google AI Studio",
    costUsd: 0.006,
  };
  const evidence = {
    estimatedCostUsd: 0.08,
    confirmedCostUsd: 0.012,
    costComplete: true,
    cases: [
      {
        kind: "project",
        status: "verified",
        reason: null,
        prompt,
        followupPrompt: "Explica tu respuesta anterior.",
        first: { ...identity, text: "Primera respuesta." },
        second: identity,
        explanation: "La evidencia del primer turno era insuficiente.",
        canaryMatched: null,
      },
    ],
  };
  mocks.get.mockResolvedValue({
    status: async () => ({
      status: "complete",
      output: { ...evidence, continuationContext: "private fixture" },
    }),
  });
  const result = await geminiDiagnosticTool.handler(args, makeToolContext());
  expect(result.structuredContent).toMatchObject({
    status: "complete",
    requestId,
    result: evidence,
  });
  expect(result.structuredContent.result).toEqual(evidence);
  expect(textContent(result)).toContain(JSON.stringify(evidence));
  expect(mocks.pricing).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each([
  { workflowStatus: "complete", diagnosticStatus: "complete" },
  { workflowStatus: "errored", diagnosticStatus: "failed" },
])(
  "returns a recovered $workflowStatus workflow when creation loses a race",
  async ({ workflowStatus, diagnosticStatus }) => {
    const evidence = {
      estimatedCostUsd: 0.06,
      confirmedCostUsd: 0.012,
      costComplete: true,
      cases: [],
    };
    mocks.get
      .mockRejectedValueOnce(new Error("instance not found"))
      .mockResolvedValueOnce({
        status: async () => ({
          status: workflowStatus,
          output: workflowStatus === "complete" ? evidence : undefined,
        }),
      });
    mocks.create.mockRejectedValueOnce(new Error("instance already exists"));

    const result = await geminiDiagnosticTool.handler(args, makeToolContext());

    expect(result.structuredContent).toMatchObject({
      status: diagnosticStatus,
      requestId,
    });
    expect(result.structuredContent.result).toEqual(
      workflowStatus === "complete" ? evidence : undefined,
    );
    expect(result.structuredContent).not.toHaveProperty("estimatedCostUsd");
    expect(mocks.create).toHaveBeenCalledTimes(1);
  },
);

it("does not restart an expired attempt whose workflow no longer exists", async () => {
  await expect(
    geminiDiagnosticTool.handler(
      { ...args, requestId: "00000000-0000-7000-8000-000000000002" },
      makeToolContext(),
    ),
  ).rejects.toThrow(/last 15 minutes/i);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("does not start a paid workflow when its existing status is unknown", async () => {
  mocks.get.mockRejectedValue(new Error("temporary workflow error"));
  await expect(
    geminiDiagnosticTool.handler(args, makeToolContext()),
  ).rejects.toThrow(/status is unknown/i);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("checks project ownership before reading workflow output", async () => {
  mocks.authorize.mockResolvedValue(null);
  await expect(
    geminiDiagnosticTool.handler({ projectId, requestId }, makeToolContext()),
  ).rejects.toThrow();
  expect(mocks.get).not.toHaveBeenCalled();
});
