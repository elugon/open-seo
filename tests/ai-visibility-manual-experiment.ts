import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";
import { seed } from "./ai-visibility-evidence-fixture";
import { structured, type McpCallResult } from "./mcp-isolation/mcp";

type Call = (
  name: string,
  args?: Record<string, unknown>,
) => Promise<McpCallResult>;

async function checkDiagnosticQuotes(ownerCall: Call, promptId: string) {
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
}

async function startAndWait(
  ownerCall: Call,
  args: Record<string, unknown>,
  expected: number,
) {
  const name = "run_ai_visibility_check";
  const {
    data: { id },
  } = structured(
    await ownerCall(name, args),
    z.object({
      data: z.object({ id: z.uuid(), expected: z.literal(expected) }),
    }),
    name,
  );
  await expect
    .poll(
      async () =>
        (await ownerCall("get_ai_visibility_run", { runId: id }))
          .structuredContent,
      { timeout: 65_000 },
    )
    .toMatchObject({
      data: {
        status: "completed",
        completed: expected,
        web: { expected: 3, completed: 3 },
        ...(args.experiment ? { openaiApi: { verifiedExplanations: 1 } } : {}),
      },
    });
  return id;
}

async function verifyConsent(
  page: Page,
  projectId: string,
  monthlyCostUsd: number,
) {
  await page.goto(`/p/${projectId}/ai-visibility`);
  const runNow = page.getByRole("button", { name: "Run now", exact: true });
  await runNow.click();
  const dialog = page.getByRole("dialog");
  const consent = dialog.getByRole("checkbox", {
    name: "Include OpenAI API experiment",
  });
  await expect(consent).toBeVisible();
  await expect(consent).not.toBeChecked();
  await consent.click();
  await expect(
    dialog.getByRole("button", { name: "Run with experiment" }),
  ).toBeEnabled();
  const monthly = dialog.getByText(/Schedule paused.*all active prompts/);
  await expect(monthly).toContainText(`$${monthlyCostUsd} a month`);
  await expect(monthly).toContainText("if enabled");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await runNow.click();
  await expect(consent).toBeVisible();
  await expect(consent).not.toBeChecked();
  await dialog.getByRole("button", { name: "Cancel" }).click();
}

export async function verifyOpenRouterHttpRun(
  ownerCall: Call,
  promptId: string,
  projectId: string,
  page: Page,
) {
  await checkDiagnosticQuotes(ownerCall, promptId);
  const estimate = "estimate_ai_visibility_cost";
  const patch = { openaiApiEnabled: true };
  const permission = await ownerCall(estimate, { patch });
  expect(permission.structuredContent).toMatchObject({
    data: { openaiApi: { ready: true, estimatedUsd: 0.083248 } },
  });
  const saved = await ownerCall("save_ai_visibility_tracker", {
    ...patch,
    openaiApiMaxCostUsd: 0.083248,
  });
  expect(saved.structuredContent).toMatchObject({
    data: { state: { tracker: { ...patch, enabled: false } } },
  });
  // An old tracker can still have both flags set after the policy changes.
  seed([
    `UPDATE ai_trackers SET gemini_api_enabled=1, gemini_api_max_cost_micros=100000 WHERE project_id='${projectId}'`,
  ]);
  const routerUsage = async () => {
    const r = await page.request.get("http://127.0.0.1:3113/router-usage");
    await expect(r).toBeOK();
    return z
      .object({ quotes: z.number(), turns: z.number() })
      .parse(await r.json());
  };
  const before = await routerUsage();
  const { data: web } = structured(
    await ownerCall(estimate),
    z.object({
      data: z.object({
        observations: z.literal(3),
        runNowCostUsd: z.literal(0.012),
        monthlyCostUsd: z.number().positive(),
      }),
    }),
    estimate,
  );
  await startAndWait(ownerCall, { maxCostUsd: web.runNowCostUsd }, 3);
  expect(await routerUsage()).toEqual(before);

  await verifyConsent(page, projectId, web.monthlyCostUsd);
  const experiment = { experiment: "openai_api", promptIds: [promptId] };
  const price = await ownerCall(estimate, experiment);
  expect(price.structuredContent).toMatchObject({
    data: {
      observations: 4,
      followupCount: 1,
      monthlyCostUsd: web.monthlyCostUsd,
      runNowCostUsd: 0.095248,
      openaiApi: { ready: true, estimatedUsd: 0.083248 },
    },
  });
  const {
    data: { experimentRevision },
  } = structured(
    price,
    z.object({ data: z.object({ experimentRevision: z.string() }) }),
    estimate,
  );
  const overCap = await ownerCall("run_ai_visibility_check", {
    ...experiment,
    experimentRevision,
    maxCostUsd: 0.095247,
  });
  expect(overCap.structuredContent).toMatchObject({
    status: "error",
    code: "COST_LIMIT_EXCEEDED",
  });
  expect((await routerUsage()).turns).toBe(before.turns);
  const runId = await startAndWait(
    ownerCall,
    { ...experiment, experimentRevision, maxCostUsd: 0.095248 },
    4,
  );
  expect((await routerUsage()).turns).toBe(before.turns + 2);
  const conversations = await ownerCall("get_ai_visibility_results", {
    runId,
    engines: ["gemini_api", "openai_api"],
    includeAnswers: true,
  });
  expect(conversations.structuredContent).toMatchObject({
    data: {
      totalCount: 1,
      answers: [
        {
          observation: { engine: "openai_api", promptId },
          sources: [{ url: "https://provider-evidence.example/guide" }],
          consultedSources: [
            { value: "https://provider-evidence.example/consulted" },
          ],
          followup: {
            answerMarkdown: "Explanation from OpenAI.",
            modelVerification: {
              status: "verified",
              originalModel: "openai/gpt-6.1-terra-20261026",
              originalProvider: "OpenAI",
              followupModel: "openai/gpt-6.1-terra-20261026",
              followupProvider: "OpenAI",
            },
          },
        },
      ],
    },
  });
}
