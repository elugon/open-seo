import { seed, verifyEvidenceBatch } from "./ai-visibility-evidence-fixture";
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { z } from "zod";
import {
  geminiApiFixtureStatements,
  verifyGeminiApiPilot,
  verifyOpenRouterHttpRun,
} from "./ai-visibility-gemini-api-fixture";
import { verifyThreeChecksSchedule } from "./ai-visibility-schedule-fixture";
import { makeTenant, project } from "./ai-visibility-e2e-auth";
import { callTool, structured } from "./mcp-isolation/mcp";

// pnpm test:e2e:ai-followups
// The app, sign-ins, API keys, tracker, estimates and reads use isolated local
// D1. The final collection test runs against local HTTP provider fixtures.
const runId = randomUUID();
const prompt = "Which tools can monitor our website?";
const question = "Which evidence did you use in your previous answer?";
const engines = [
  { engine: "chatgpt", label: "ChatGPT", provider: "brightdata", units: 1 },
  { engine: "gemini", label: "Gemini", provider: "apify", units: 2 },
  {
    engine: "google_ai_mode",
    label: "Google AI Mode",
    provider: "serpapi",
    units: 2,
  },
].map((item) => ({ ...item, id: randomUUID() }));

let owner: Awaited<ReturnType<typeof makeTenant>>;
let other: typeof owner;
let anon: APIRequestContext;
let projectId: string;
let otherProjectId: string;
let promptId: string;

function ownerCall(name: string, args: Record<string, unknown> = {}) {
  return callTool(anon, owner.key, { name, arguments: { projectId, ...args } });
}

test.beforeAll(async ({ playwright, baseURL }) => {
  if (!baseURL) throw new Error("Missing test server URL");
  anon = await playwright.request.newContext({ baseURL });
  owner = await makeTenant(playwright.request, baseURL, "owner");
  other = await makeTenant(playwright.request, baseURL, "other");
  projectId = await project(anon, owner.key, "Owner");
  otherProjectId = await project(anon, other.key, "Other");
  const saved = await ownerCall("save_ai_visibility_tracker", {
    engines: engines.map(({ engine }) => engine),
    locationCode: 2724,
    languageCode: "es",
    prompts: [{ text: prompt }],
  });
  const {
    data: { state },
  } = structured(
    saved,
    z.object({
      data: z.object({
        state: z.object({
          tracker: z.object({ id: z.uuid() }),
          prompts: z.array(z.object({ id: z.uuid(), text: z.string() })),
        }),
      }),
    }),
    "save_ai_visibility_tracker",
  );
  const savedPrompt = state.prompts.find((p) => p.text === prompt);
  if (!savedPrompt)
    throw new Error("Saved tracker did not include the test prompt");
  promptId = savedPrompt.id;
  const paused = await ownerCall("set_ai_visibility_schedule", {
    enabled: false,
  });
  expect(paused.structuredContent).toMatchObject({
    data: { state: { tracker: { enabled: false } } },
  });
  const now = new Date().toISOString();
  const inserts = engines.flatMap(({ id, engine, provider, units }) => {
    const complete = engine !== "google_ai_mode";
    const source = `https://${provider}.example/review`;
    const rows = [
      `INSERT INTO ai_observations (id, run_id, prompt_id, engine, methodology, branded, status, collected_at, answer_markdown)
       VALUES ('${id}', '${runId}', '${promptId}', '${engine}', '${provider}', 0, 'completed', '${now}', 'Original answer from ${provider}.')`,
      `INSERT INTO ai_followups (observation_id, prompt, version, brand_name, brand_domain, price_micros, status, answer_markdown)
       VALUES ('${id}', '${question}', 1, 'Owner', 'example.com', 10000, '${complete ? "completed" : "unavailable"}', ${complete ? `'Diagnostic answer from ${provider}.'` : "NULL"})`,
      `INSERT INTO ai_followup_operations (observation_id, step, receipt, continuation_token, started_at, finalized_at, units)
       VALUES ('${id}', 1, 'private-receipt-${runId}', 'private-token-${runId}', '${now}', '${now}', ${complete ? units : 1})`,
    ];
    if (complete)
      rows.push(`INSERT INTO ai_followup_sources (id, observation_id, url, domain, title, position)
      VALUES ('${randomUUID()}', '${id}', '${source}', '${provider}.example', 'Evidence from ${provider}', 1)`);
    return rows;
  });
  seed([
    `INSERT INTO ai_runs (id, tracker_id, project_id, trigger, status, location_code, language_code, created_at, completed_at)
     VALUES ('${runId}', '${state.tracker.id}', '${projectId}', 'manual', 'completed', 2724, 'es', '${now}', '${now}')`,
    ...inserts,
    ...geminiApiFixtureStatements({ runId, promptId, question, now }),
  ]);
});

test.afterAll(async () => {
  await Promise.all([
    anon?.dispose(),
    owner?.api.dispose(),
    other?.api.dispose(),
  ]);
});

test("rejects reactivating retired web conversations and quotes DataForSEO", async () => {
  const tracker = await ownerCall("get_ai_visibility_tracker");
  expect(tracker.structuredContent).toMatchObject({
    data: { tracker: { followupsEnabled: false } },
  });
  const quote = await ownerCall("estimate_ai_visibility_cost", {
    patch: { followupsEnabled: true },
  });
  expect(quote.structuredContent).toMatchObject({
    data: {
      followupCount: 0,
      followupsReady: false,
      observations: 3,
      runNowCostUsd: 0.012,
      providerBreakdown: expect.arrayContaining(
        engines.map(({ engine }) =>
          expect.objectContaining({
            engine,
            provider: "dataforseo",
            units: 1,
            followups: 0,
          }),
        ),
      ),
    },
  });
  const declined = await ownerCall("save_ai_visibility_tracker", {
    followupsEnabled: true,
    followupsMaxCostUsd: 0.1,
  });
  expect(declined.structuredContent).toMatchObject({
    status: "error",
    code: "PROVIDER_NOT_CONFIGURED",
    message: expect.stringMatching(/retired/),
  });
});

test("MCP reports the end of history without suggesting a paid check", async () => {
  const page = await ownerCall("get_ai_visibility_tracker", {
    beforeRunId: runId,
  });
  expect(page.structuredContent).toMatchObject({
    data: { recentRuns: [], nextBeforeRunId: null },
  });
  expect(page.text).toContain("No earlier runs");
  expect(page.text).not.toMatch(/No answers yet|run_ai_visibility_check/);
});

test("MCP reports diagnostic status and usage separately from original answers", async () => {
  const run = await ownerCall("get_ai_visibility_run", { runId });
  expect(run.structuredContent).toMatchObject({
    data: {
      completed: 5,
      followups: {
        expected: 5,
        completed: 4,
        failed: 0,
        pending: 0,
        unavailable: 1,
        unconfirmed: 0,
      },
      usage: expect.arrayContaining(
        engines.map(({ engine, provider, units }) =>
          expect.objectContaining({
            provider,
            estimatedUnits: units,
            confirmedUnits: engine === "google_ai_mode" ? 1 : units,
          }),
        ),
      ),
    },
  });
  const results = await ownerCall("get_ai_visibility_results", { runId });
  expect(results.structuredContent).toMatchObject({
    data: {
      totalCount: 3,
      rows: expect.arrayContaining(
        engines.map(({ engine, provider }) =>
          expect.objectContaining({
            engine,
            methodology: provider,
            followupStatus:
              engine === "google_ai_mode" ? "unavailable" : "completed",
          }),
        ),
      ),
    },
  });
  const sources = await ownerCall("get_ai_visibility_sources", { runId });
  expect(sources.structuredContent).toMatchObject({ data: { rows: [] } });
});

test("a legacy export created through MCP can only be downloaded within its workspace", async () => {
  const result = await ownerCall("export_ai_visibility_data", {
    runId,
    format: "csv",
    engines: ["gemini"],
  });
  const { data } = structured(
    result,
    z.object({ data: z.object({ url: z.url() }) }),
    "export_ai_visibility_data",
  );
  const url = new URL(data.url);
  const path = url.pathname + url.search;
  expect((await other.api.get(path)).status()).toBe(404);
  const download = await owner.api.get(path);
  await expect(download).toBeOK();
  const csv = await download.text();
  expect(csv).toContain('"run_legacy_provider_equivalent_usd"');
  expect(csv).toContain('"Diagnostic answer from apify."');
  expect(csv).toContain('"0.02","0.02","","0"');
  expect(csv).not.toContain(`private-token-${runId}`);
  expect(csv).not.toContain(`private-receipt-${runId}`);
});

test("the tracker displays a finished run's explanations and usage on first load", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    storageState: await owner.api.storageState(),
  });
  try {
    const page = await context.newPage();
    await page.goto(`/p/${projectId}`);
    await page.getByRole("link", { name: "Prompt Tracking" }).click();
    const status = page
      .locator('[aria-live="polite"][aria-atomic="true"]')
      .filter({
        hasText: "AI explanations · 4 of 5 collected · 1 unavailable",
      });
    await expect(status).toBeVisible();
    await page.getByText("Provider usage", { exact: true }).click();
    await expect(
      page.getByText("2 of 2 estimated answers confirmed"),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test("authenticated prompt page displays the same two turns and citations as MCP", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    storageState: await owner.api.storageState(),
  });
  try {
    const page = await context.newPage();
    await page.goto(`/p/${projectId}/ai-visibility/prompts/${promptId}`);
    await expect(page.getByRole("heading", { name: prompt })).toBeVisible();
    await page.goto(
      `/p/${projectId}/ai-visibility/prompts/${promptId}?runId=${runId}`,
    );
    await expect(page.getByText(/^Original answer from /)).toBeVisible();
    for (const { id, label, provider, engine } of engines) {
      const result = await ownerCall("get_ai_visibility_answer", {
        observationId: id,
      });
      expect(result.body).not.toContain(`private-token-${runId}`);
      expect(result.body).not.toContain(`private-receipt-${runId}`);
      const { data } = structured(
        result,
        z.object({
          data: z.object({
            answerMarkdown: z.string(),
            sources: z.array(z.unknown()),
            followup: z.object({
              prompt: z.string(),
              answerMarkdown: z.string().nullable(),
              sources: z.array(
                z.object({ title: z.string(), url: z.string() }),
              ),
            }),
          }),
        }),
        "get_ai_visibility_answer",
      );
      expect(data.sources).toEqual([]);
      expect(data.answerMarkdown).toBe(`Original answer from ${provider}.`);
      expect(data.followup.prompt).toBe(question);
      await page.getByRole("combobox", { name: "AI provider" }).click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await expect(
        page.getByText(data.answerMarkdown, { exact: true }),
      ).toBeVisible();
      const followup = page.getByRole("region", { name: "AI explanation" });
      await followup.getByText("Follow-up question", { exact: true }).click();
      await expect(
        followup.getByText(data.followup.prompt, { exact: true }),
      ).toBeVisible();
      if (engine === "google_ai_mode") {
        expect(data.followup.answerMarkdown).toBeNull();
        await expect(followup.getByRole("status")).toContainText("unavailable");
      } else {
        expect(data.followup.answerMarkdown).toBe(
          `Diagnostic answer from ${provider}.`,
        );
        await expect(
          followup.getByText(data.followup.answerMarkdown!, { exact: true }),
        ).toBeVisible();
        expect(data.followup.sources).toHaveLength(1);
        const [citation] = data.followup.sources;
        await expect(
          followup.getByRole("link", { name: citation.title }),
        ).toHaveAttribute("href", citation.url);
      }
    }
  } finally {
    await context.close();
  }
});

test("a second workspace cannot read the owner's follow-up by either project ID or observation ID", async ({
  browser,
  baseURL,
}) => {
  const observationId = engines[0].id;
  for (const claimedProject of [otherProjectId, projectId]) {
    const denied = await callTool(anon, other.key, {
      name: "get_ai_visibility_answer",
      arguments: { projectId: claimedProject, observationId },
    });
    expect(denied.isError).toBe(true);
    if (claimedProject === otherProjectId)
      expect(denied.structuredContent).toMatchObject({
        status: "error",
        code: "ANSWER_NOT_FOUND",
      });
    expect(denied.body).not.toContain("Diagnostic answer");
  }
  const context = await browser.newContext({
    baseURL,
    storageState: await other.api.storageState(),
  });
  try {
    const page = await context.newPage();
    await page.goto(`/p/${projectId}/ai-visibility/prompts/${promptId}`);
    await expect(page).not.toHaveURL(new RegExp(projectId));
    await expect(
      page.getByRole("region", { name: "AI explanation" }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("both OpenRouter series keep web coverage separate and expose verified explanations and actual cost", async ({
  browser,
  baseURL,
  request,
}) => {
  const usage = async () => {
    const response = await request.get("http://127.0.0.1:3113/usage");
    await expect(response).toBeOK();
    return z.number().parse(await response.json());
  };
  const before = await usage();
  await verifyGeminiApiPilot({
    browser,
    baseURL,
    ownerCall,
    storageState: await owner.api.storageState(),
    projectId,
    prompt,
    runId,
    question,
  });
  expect(await usage()).toEqual(before);
});

test("MCP recovers all 25 prompts, 75 web answers and 50 explanations from a manual run", async () => {
  await verifyEvidenceBatch(
    await project(anon, owner.key, "Full evidence"),
    engines.map(({ engine }) => engine),
    question,
    ownerCall,
  );
});

test("authenticates, quotes, activates and runs both API series against HTTP fixtures", async () => {
  await verifyOpenRouterHttpRun(ownerCall, promptId);
});

test("saves three monthly checks through MCP without starting a baseline", async ({
  browser,
  baseURL,
}) => {
  const calendarProjectId = await project(anon, owner.key, "Calendar schedule");
  await verifyThreeChecksSchedule({
    projectId: calendarProjectId,
    call: (name, args) =>
      ownerCall(name, { ...args, projectId: calendarProjectId }),
    browser,
    baseURL,
    storageState: await owner.api.storageState(),
  });
});
