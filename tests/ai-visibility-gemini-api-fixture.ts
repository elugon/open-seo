import { randomUUID } from "node:crypto";
import {
  expect,
  type Browser,
  type BrowserContextOptions,
} from "@playwright/test";
import { z } from "zod";
import { structured, type McpCallResult } from "./mcp-isolation/mcp";

const apiCases = [
  {
    engine: "gemini_api",
    label: "Gemini API",
    model: "google/gemini-3.8-flash-20260902",
    provider: "Google AI Studio",
    firstCharge: 0.01,
    secondCharge: 0.002,
    totalCharge: 0.012,
  },
  {
    engine: "openai_api",
    label: "OpenAI API",
    model: "openai/gpt-5-mini-2025-08-07",
    provider: "OpenAI",
    firstCharge: 0.007,
    secondCharge: 0.00571875,
    totalCharge: 0.01271875,
  },
].map((profile) => ({
  ...profile,
  id: randomUUID(),
  original: `${profile.label} answered using evidence from the original source.`,
  followup: `${profile.label} explained its previous answer.`,
  source: `https://api-evidence.example/${profile.engine}`,
  privateContext: `private-replay-${profile.engine}`,
}));

export function geminiApiFixtureStatements({
  runId,
  promptId,
  question,
  now,
}: {
  runId: string;
  promptId: string;
  question: string;
  now: string;
}) {
  return apiCases.flatMap((geminiApi) => [
    `INSERT INTO ai_observations (id, run_id, prompt_id, engine, methodology, branded, status, collected_at, answer_markdown)
       VALUES ('${geminiApi.id}', '${runId}', '${promptId}', '${geminiApi.engine}', 'openrouter', 0, 'completed', '${now}', '${geminiApi.original}')`,
    `INSERT INTO ai_sources (id, observation_id, url, domain, title, position)
       VALUES ('${randomUUID()}', '${geminiApi.id}', '${geminiApi.source}', 'api-evidence.example', 'Original ${geminiApi.label} evidence', 1)`,
    `INSERT INTO ai_followups (observation_id, prompt, version, brand_name, brand_domain, price_micros, status, answer_markdown, original_model, original_model_provider, followup_model, followup_model_provider, model_verification)
       VALUES ('${geminiApi.id}', '${question}', 1, 'Owner', 'example.com', 50000, 'completed', '${geminiApi.followup}', '${geminiApi.model}', '${geminiApi.provider}', '${geminiApi.model}', '${geminiApi.provider}', 'verified')`,
    `INSERT INTO ai_followup_operations (observation_id, step, context_json, started_at, finalized_at, units, charge_micros, charge_usd_exact)
       VALUES
       ('${geminiApi.id}', 1, '${JSON.stringify({ replay: geminiApi.privateContext })}', '${now}', '${now}', 1, ${Math.round(geminiApi.firstCharge * 1e6)}, ${geminiApi.firstCharge}),
       ('${geminiApi.id}', 2, NULL, '${now}', '${now}', 1, ${Math.round(geminiApi.secondCharge * 1e6)}, ${geminiApi.secondCharge})`,
  ]);
}

export async function verifyGeminiApiPilot({
  browser,
  baseURL,
  ownerCall,
  storageState,
  projectId,
  prompt,
  runId,
  question,
}: {
  browser: Browser;
  baseURL?: string;
  ownerCall: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<McpCallResult>;
  storageState: BrowserContextOptions["storageState"];
  projectId: string;
  prompt: string;
  runId: string;
  question: string;
}) {
  const web = await ownerCall("get_ai_visibility_results", { runId });
  expect(web.structuredContent).toMatchObject({
    data: { coverage: { expected: 3, completed: 3 }, totalCount: 3 },
  });
  const run = await ownerCall("get_ai_visibility_run", { runId });
  expect(run.structuredContent).toMatchObject({
    data: {
      completed: 5,
      geminiApi: { expected: 1, completed: 1, verifiedExplanations: 1 },
      openaiApi: { expected: 1, completed: 1, verifiedExplanations: 1 },
      usageByEngine: expect.arrayContaining(
        apiCases.map((profile) =>
          expect.objectContaining({
            engine: profile.engine,
            provider: "openrouter",
            confirmedChargeUsd: profile.totalCharge,
            turns: [
              expect.objectContaining({
                step: 1,
                confirmedChargeUsd: profile.firstCharge,
              }),
              expect.objectContaining({
                step: 2,
                confirmedChargeUsd: profile.secondCharge,
              }),
            ],
            confirmedUnits: 2,
            estimatedUsd: 0.05,
            unknownOperations: 0,
          }),
        ),
      ),
    },
  });
  expect(run.text).toContain("0.00571875");

  for (const geminiApi of apiCases) {
    const api = await ownerCall("get_ai_visibility_results", {
      runId,
      engines: [geminiApi.engine],
    });
    expect(api.structuredContent).toMatchObject({
      data: {
        coverage: { expected: 1, completed: 1 },
        rows: [
          {
            id: geminiApi.id,
            engine: geminiApi.engine,
            methodology: "openrouter",
          },
        ],
      },
    });
    const answer = await ownerCall("get_ai_visibility_answer", {
      observationId: geminiApi.id,
    });
    expect(answer.structuredContent).toMatchObject({
      data: {
        requestedLocationCode: 2724,
        requestedLanguageCode: "es",
        answerMarkdown: geminiApi.original,
        sources: [{ url: geminiApi.source }],
        followup: {
          prompt: question,
          answerMarkdown: geminiApi.followup,
          sources: [],
          modelVerification: {
            status: "verified",
            originalModel: geminiApi.model,
            originalProvider: geminiApi.provider,
            followupModel: geminiApi.model,
            followupProvider: geminiApi.provider,
          },
        },
      },
    });
    expect(answer.text).toContain(geminiApi.followup);
    expect(answer.text).toContain("verified");
    expect(answer.body).not.toContain(geminiApi.privateContext);
  }

  const context = await browser.newContext({
    baseURL,
    storageState,
  });
  try {
    const page = await context.newPage();
    for (const geminiApi of apiCases) {
      await page.goto(`/p/${projectId}/ai-visibility`);
      await expect(
        page.getByText(
          `${geminiApi.label} · OpenRouter · 1 of 1 answers · 1 verified explanation`,
        ),
      ).toBeVisible();
      await page.getByText("Provider usage", { exact: true }).click();
      await expect(
        page.getByText(`$${geminiApi.totalCharge} confirmed charge`, {
          exact: false,
        }),
      ).toBeVisible();

      await page
        .getByRole("textbox", { name: "Search tracked prompts" })
        .locator("..")
        .getByRole("button", { name: geminiApi.label, exact: true })
        .click();
      const link = page.getByRole("link", { name: prompt, exact: true });
      await link.press("Enter");
      await expect(
        page.getByRole("combobox", { name: "AI provider" }),
      ).toContainText(`${geminiApi.label} · OpenRouter`);
      await expect(
        page.getByText(geminiApi.original, { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", {
          name: `Original ${geminiApi.label} evidence`,
        }),
      ).toHaveAttribute("href", geminiApi.source);
      const explanation = page.getByRole("region", { name: "AI explanation" });
      await expect(
        explanation.getByText("Same model and provider verified"),
      ).toBeVisible();
      await expect(explanation.getByText(geminiApi.followup)).toBeVisible();
      await expect(
        explanation.getByText(question, { exact: true }),
      ).toBeHidden();
      await explanation.getByText("Follow-up question and usage").click();
      await expect(
        explanation.getByText(question, { exact: true }),
      ).toBeVisible();
      await expect(explanation.getByText("Initial turn")).toBeVisible();
      await page.goBack();
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", new RegExp(geminiApi.engine));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const tab = page.getByRole("tab", { name: "Explanations" });
    await tab.click();
    const list = page.getByRole("region", { name: "API explanations" });
    await expect(list.getByText(prompt, { exact: true })).toHaveCount(1);
    const openaiLink = list.getByRole("link", {
      name: /AI explanation.*OpenAI API/,
    });
    await expect(openaiLink).toBeVisible();
    await openaiLink.click();
    const views = page.getByRole("group", { name: "Answer view" });
    const followup = page.getByText(apiCases[1].followup, { exact: true });
    const source = page.getByRole("link", {
      name: "Original OpenAI API evidence",
    });
    await expect(followup).toBeVisible();
    await views.getByText("Sources").click();
    await expect(followup).toBeHidden();
    await expect(source).toBeVisible();
    await expect(source).toHaveAttribute("href", apiCases[1].source);
    await views.getByText("Answer").click();
    await expect(followup).toBeVisible();
    await page.goBack();
    const gemini = apiCases[0];
    await page
      .getByRole("link", { name: /AI explanation.*Gemini API/ })
      .click();
    const heading = page.getByRole("heading", { name: "AI explanation" });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await page.reload();
    await expect(
      page.getByText(gemini.followup, { exact: true }),
    ).toBeVisible();
    await expect(heading).toBeInViewport();
    expect(new URL(page.url()).searchParams.get("runId")).toBe(runId);
    await page.getByRole("link", { name: "All explanations" }).click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
  } finally {
    await context.close();
  }
}

export async function verifyOpenRouterHttpRun(
  ownerCall: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<McpCallResult>,
  promptId: string,
) {
  const timestamp = Date.now().toString(16).padStart(12, "0");
  const quotes = [
    {
      engine: "gemini_api",
      estimate: 0.129552,
      search: 0.042,
      limits: { replayBytes: 16_384, outputTokens: 4_096 },
    },
    {
      engine: "openai_api",
      estimate: 0.185648,
      search: 0.03,
      limits: { replayBytes: 65_536, outputTokens: 2_048 },
    },
  ];
  await Promise.all(
    quotes.map(async ({ engine, estimate, search, limits }) => {
      const requestId = `${timestamp.slice(0, 8)}-${timestamp.slice(8)}-7${randomUUID().slice(15)}`;
      const tool = "openrouter_api_diagnostic";
      const args = { engine, requestId };
      const quote = await ownerCall(tool, { ...args, quotePromptId: promptId });
      expect(quote.structuredContent).toMatchObject({
        requestId,
        status: "quoted",
        estimatedCostUsd: estimate,
        projectSearchAllowanceUsd: search,
        projectContinuationLimits: limits,
      });
      const status = await ownerCall(tool, args);
      expect(status.structuredContent).toMatchObject({
        requestId,
        status: "missing",
      });
    }),
  );

  const patch = { geminiApiEnabled: true, openaiApiEnabled: true };
  const price = await ownerCall("estimate_ai_visibility_cost", { patch });
  const apiQuote = z.object({
    ready: z.literal(true),
    estimatedUsd: z.number().positive(),
  });
  const { data: quote } = structured(
    price,
    z.object({
      data: z.object({
        observations: z.literal(5),
        followupCount: z.literal(2),
        geminiApi: apiQuote,
        openaiApi: apiQuote,
        runNowCostUsd: z.number().positive(),
      }),
    }),
    "estimate_ai_visibility_cost",
  );
  expect(quote.geminiApi.estimatedUsd).toBe(0.081936);
  expect(quote.openaiApi.estimatedUsd).toBe(0.083248);
  const saved = await ownerCall("save_ai_visibility_tracker", {
    ...patch,
    geminiApiMaxCostUsd: quote.geminiApi.estimatedUsd,
    openaiApiMaxCostUsd: quote.openaiApi.estimatedUsd,
  });
  expect(saved.structuredContent).toMatchObject({
    data: { state: { tracker: { ...patch, enabled: false } } },
  });
  const start = await ownerCall("run_ai_visibility_check", {
    maxCostUsd: quote.runNowCostUsd,
  });
  const {
    data: { id },
  } = structured(
    start,
    z.object({
      data: z.object({ id: z.uuid(), expected: z.literal(5) }),
    }),
    "run_ai_visibility_check",
  );
  await expect
    .poll(
      async () => {
        const r = await ownerCall("get_ai_visibility_run", { runId: id });
        return r.structuredContent;
      },
      { timeout: 65_000 },
    )
    .toMatchObject({
      data: {
        status: "completed",
        completed: 5,
        geminiApi: { verifiedExplanations: 1 },
        openaiApi: { verifiedExplanations: 1 },
      },
    });
  const web = await ownerCall("get_ai_visibility_results", { runId: id });
  expect(web.structuredContent).toMatchObject({
    data: { coverage: { expected: 3, completed: 3 } },
  });
  const conversations = await ownerCall("get_ai_visibility_results", {
    runId: id,
    engines: ["gemini_api", "openai_api"],
    includeAnswers: true,
  });
  const {
    data: { answers },
  } = structured(
    conversations,
    z.object({
      data: z.object({
        answers: z
          .array(
            z.looseObject({ observation: z.object({ engine: z.string() }) }),
          )
          .length(2),
      }),
    }),
    "get_ai_visibility_results",
  );
  for (const answer of answers)
    expect(answer).toMatchObject({
      sources: [{ url: "https://provider-evidence.example/guide" }],
      consultedSources: [
        { value: "https://provider-evidence.example/consulted" },
      ],
    });
  expect(
    answers.find(({ observation }) => observation.engine === "openai_api"),
  ).toMatchObject({
    followup: {
      modelVerification: {
        status: "verified",
        originalModel: "openai/gpt-6.1-terra-20261026",
        originalProvider: "OpenAI",
        followupModel: "openai/gpt-6.1-terra-20261026",
        followupProvider: "OpenAI",
      },
    },
  });
}
