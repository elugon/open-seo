import { expect, it, vi } from "vitest";
import { z } from "zod";
import * as definitions from "./ai-visibility-tools";
import { makeToolContext, textContent } from "./tool-test-support";
const mocks = vi.hoisted(() => ({
  service: {
    getResults: vi.fn(),
    getSources: vi.fn(),
    getRun: vi.fn(),
    getAnswer: vi.fn(),
  },
}));
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@/server/features/projects/services/ProjectService", () => ({
  ProjectService: {
    getProjectForOrganization: async () => ({
      id: "00000000-0000-4000-8000-000000000001",
      domain: "example.com",
    }),
  },
}));
vi.mock("@/server/features/ai-visibility/services/AiVisibilityService", () => ({
  AiVisibilityService: mocks.service,
}));
const projectId = "00000000-0000-4000-8000-000000000001";
const runId = "00000000-0000-4000-8000-000000000002";
const context = makeToolContext();
const run = null;

it.each([
  ["chatgpt", "12 pages cited in the initial answer"],
  [
    "openai_api",
    "12 historical sources for the initial answer (citation status uncertain)",
  ],
])(
  "reports the initial source total on a text-only %s page",
  async (engine, summary) => {
    const observationId = "00000000-0000-4000-8000-000000000003";
    mocks.service.getAnswer.mockResolvedValueOnce({
      observation: {
        id: observationId,
        runId,
        promptId: "prompt",
        prompt: "Which app?",
        topic: "Fitness",
        branded: false,
        engine,
        status: "completed",
        brands: [],
        answerStatus: "answered",
        citationCount: 12,
        collectedAt: null,
        error: null,
      },
      answerText: "An answer",
      answerMarkdown: "An answer",
      sources: [],
      mentions: [],
      requestedLocationCode: 2724,
      requestedLanguageCode: "es",
      truncated: true,
      nextCursor: "next",
    });
    const result = await definitions.getAiVisibilityAnswerTool.handler(
      { projectId, observationId },
      context,
    );
    expect(textContent(result)).toContain(summary);
    expect(textContent(result)).toContain("Next cursor next");
  },
);

it.each(["neutral", "branded", "all"] as const)(
  "puts the %s cohort before result and source totals",
  async (branded) => {
    const common = {
      runId,
      rows: [],
      totalCount: 0,
      nextCursor: null,
      coverage: {
        expected: 0,
        completed: 0,
        noAnswer: 0,
        failed: 0,
        pending: 0,
        unknown: 0,
      },
      appliedFilters: { competitorGap: false, branded },
      truncated: false,
    };
    mocks.service.getResults.mockResolvedValue({
      ...common,
      run,
      summaries: [],
    });
    mocks.service.getSources.mockResolvedValue({
      ...common,
      groupBy: "url",
      appliedFilters: { ...common.appliedFilters, ownership: "all" },
    });
    const expected =
      branded === "neutral"
        ? "Scope: neutral prompts only. Branded diagnostics are excluded; these are not whole-run totals."
        : branded === "branded"
          ? "Scope: branded diagnostics only. Neutral discovery prompts are excluded."
          : "Scope: neutral and branded prompts.";
    const results = definitions.getAiVisibilityResultsTool;
    const sources = definitions.getAiVisibilitySourcesTool;
    expect(
      textContent(
        await results.handler(
          z.object(results.config.inputSchema).parse({ projectId, branded }),
          context,
        ),
      ).startsWith(expected),
    ).toBe(true);
    expect(
      textContent(
        await sources.handler(
          z.object(sources.config.inputSchema).parse({ projectId, branded }),
          context,
        ),
      ).startsWith(expected),
    ).toBe(true);
  },
);

it("keeps historical provider subtotals separate from pending totals in both MCP payloads", async () => {
  const usage = {
    provider: "apify",
    unit: "answers",
    estimatedUnits: 4,
    confirmedUnits: 2,
    unknownOperations: 1,
    equivalentUsd: 0.00404,
    confirmedChargeUsd: null,
    confirmedSubtotalUsd: 0.003,
  };
  mocks.service.getRun.mockResolvedValueOnce({
    id: runId,
    expected: 2,
    completed: 2,
    failed: 0,
    pending: 0,
    status: "completed",
    trigger: "manual",
    createdAt: "2026-09-05T00:00:00Z",
    completedAt: "2026-09-05T00:01:00Z",
    pollAfterSeconds: 30,
    usage: [usage],
  });

  const result = await definitions.getAiVisibilityRunTool.handler(
    { projectId, runId },
    context,
  );

  expect(result.structuredContent).toMatchObject({
    data: { usage: [usage] },
  });
  expect(JSON.parse(textContent(result).split("\n").at(-1)!)).toMatchObject({
    data: { usage: [usage] },
  });
  expect(textContent(result)).toContain(
    "Confirmed subtotal for apify: $0.003. Provider total pending.",
  );
});
