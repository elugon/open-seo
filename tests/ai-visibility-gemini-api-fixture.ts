import { randomUUID } from "node:crypto";
import {
  expect,
  type Browser,
  type BrowserContextOptions,
} from "@playwright/test";
import type { McpCallResult } from "./mcp-isolation/mcp";

const geminiApi = {
  id: randomUUID(),
  model: "google/gemini-3.8-flash-20260902",
  provider: "Google AI Studio",
  original: "Gemini API answered using evidence from the original source.",
  followup: "Gemini API explained its previous answer.",
  source: "https://api-evidence.example/guide",
  privateContext: "private-replay-fixture",
};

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
  return [
    `INSERT INTO ai_observations (id, run_id, prompt_id, engine, methodology, branded, status, collected_at, answer_markdown)
       VALUES ('${geminiApi.id}', '${runId}', '${promptId}', 'gemini_api', 'openrouter', 0, 'completed', '${now}', '${geminiApi.original}')`,
    `INSERT INTO ai_sources (id, observation_id, url, domain, title, position)
       VALUES ('${randomUUID()}', '${geminiApi.id}', '${geminiApi.source}', 'api-evidence.example', 'Original Gemini API evidence', 1)`,
    `INSERT INTO ai_followups (observation_id, prompt, version, brand_name, brand_domain, price_micros, status, answer_markdown, original_model, original_model_provider, followup_model, followup_model_provider, model_verification)
       VALUES ('${geminiApi.id}', '${question}', 1, 'Owner', 'example.com', 50000, 'completed', '${geminiApi.followup}', '${geminiApi.model}', '${geminiApi.provider}', '${geminiApi.model}', '${geminiApi.provider}', 'verified')`,
    `INSERT INTO ai_followup_operations (observation_id, step, context_json, started_at, finalized_at, units, charge_micros)
       VALUES
       ('${geminiApi.id}', 1, '${JSON.stringify({ replay: geminiApi.privateContext })}', '${now}', '${now}', 1, 10000),
       ('${geminiApi.id}', 2, NULL, '${now}', '${now}', 1, 2000)`,
  ];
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
  const api = await ownerCall("get_ai_visibility_results", {
    runId,
    engines: ["gemini_api"],
  });
  expect(api.structuredContent).toMatchObject({
    data: {
      coverage: { expected: 1, completed: 1 },
      rows: [
        { id: geminiApi.id, engine: "gemini_api", methodology: "openrouter" },
      ],
    },
  });
  const run = await ownerCall("get_ai_visibility_run", { runId });
  expect(run.structuredContent).toMatchObject({
    data: {
      geminiApi: { expected: 1, completed: 1, verifiedExplanations: 1 },
      usage: expect.arrayContaining([
        {
          provider: "openrouter",
          unit: "requests",
          estimatedUnits: 2,
          confirmedUnits: 2,
          estimatedUsd: 0.05,
          equivalentUsd: null,
          confirmedChargeUsd: 0.012,
          unknownOperations: 0,
        },
      ]),
    },
  });
  expect(run.text).toContain("0.012");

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

  const context = await browser.newContext({
    baseURL,
    storageState,
  });
  try {
    const page = await context.newPage();
    await page.goto(`/p/${projectId}/ai-visibility`);
    await page
      .getByRole("dialog", { name: "One quick setup step" })
      .getByRole("button", { name: "Dismiss" })
      .click();
    await expect(
      page.getByText("Gemini API · 1 of 1 answers · 1 verified explanation"),
    ).toBeVisible();
    await page.getByText("Provider usage", { exact: true }).click();
    await expect(
      page.getByText("$0.012 confirmed charge", { exact: false }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Gemini API", exact: true }).click();
    await page.getByRole("link", { name: prompt, exact: true }).click();
    await page
      .getByRole("dialog", { name: "One quick setup step" })
      .getByRole("button", { name: "Dismiss" })
      .click();
    await page.getByRole("combobox", { name: "AI provider" }).click();
    await page.getByRole("option", { name: "Gemini API · OpenRouter" }).click();
    await expect(
      page.getByText(geminiApi.original, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Original Gemini API evidence" }),
    ).toHaveAttribute("href", geminiApi.source);
    const explanation = page.getByRole("region", { name: "AI explanation" });
    await expect(
      explanation.getByText("Same model and provider verified"),
    ).toBeVisible();
    await expect(explanation.getByText(geminiApi.followup)).toBeVisible();
  } finally {
    await context.close();
  }
}
