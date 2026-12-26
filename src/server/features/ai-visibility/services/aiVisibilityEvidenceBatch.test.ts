import { exportAiData } from "./aiVisibilityExport";
import { beforeEach, it, expect, vi } from "vitest";
import {
  normalizeAiAnswer,
  type AiCitation,
} from "../providers/dataforseoEvidence";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import { saveAiAnswer, consultedPages } from "./aiVisibilityAnswerEvidence";
import { loadAiAnswer, loadAiEvidenceBatch } from "./aiVisibilityResults";
import {
  projectId,
  own,
  seedRun,
  seedFollowup,
} from "./aiVisibilityResultsTestFixture";
const { testDb } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } = await import("../aiVisibilityTestDb");
  return { testDb: await createAiVisibilityTestDb() };
});
const r2Put = vi.hoisted(() => vi.fn<(key: string, body: string) => void>());
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", R2: { put: r2Put } },
}));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));
const query = { projectId, branded: "all" as const, limit: 25 };

beforeEach(() => testDb.seedProject());

it("presents Google Markdown without moving evidence or changing the CSV", async () => {
  const markdown = "😀 Café ** (Pro):** OpenSEO";
  const runId = await seedRun("manual", [{}]);
  const observationId = runId + ":prompt-0";
  await testDb.client.execute(
    "UPDATE ai_observations SET engine='google_ai_mode'",
  );
  await saveAiAnswer(
    observationId,
    normalizeAiAnswer(markdown, [{ url: "https://openseo.so/" }], null, 1),
    [own],
  );
  const answer = await loadAiAnswer({ projectId, observationId });
  expect(answer).toMatchObject({
    answerMarkdown: "😀 Café (Pro): OpenSEO",
    answerText: "😀 Café  (Pro): OpenSEO",
    observation: {
      brands: [{ firstMention: 16, mentioned: true, cited: true }],
    },
    mentions: [{ domain: "openseo.so", spans: [{ start: 16, end: 23 }] }],
    sources: [{ url: "https://openseo.so/" }],
  });
  const input = {
    ...query,
    runId,
    includeHistory: false,
    competitorGap: false,
  };
  await exportAiData({ ...input, format: "json" }, "https://app.openseo.so");
  expect(JSON.parse(r2Put.mock.calls[0][1])).toMatchObject({
    answers: [answer],
  });
  await exportAiData({ ...input, format: "csv" }, "https://app.openseo.so");
  expect(r2Put.mock.calls[1][1]).toContain('"😀 Café  (Pro): OpenSEO"');
  const stored = await testDb.client.execute(
    "SELECT answer_markdown FROM ai_observations",
  );
  expect(stored.rows[0].answer_markdown).toBe(markdown);
});

it("scopes Google presentation to known web captures and restarts stale batches", async () => {
  const markdown = "Daily**:**";
  const runId = await seedRun(
    "manual",
    Array.from({ length: 5 }, () => ({ markdown })),
  );
  await testDb.client.execute(`
    UPDATE ai_observations SET engine='google_ai_mode',
      processing_version=CASE prompt_id WHEN 'prompt-1' THEN 1 WHEN 'prompt-2' THEN 2 END,
      methodology=CASE WHEN prompt_id='prompt-3' THEN 'brightdata' END
    WHERE prompt_id != 'prompt-4'
  `);
  const input = {
    ...query,
    runId,
    includeHistory: false,
    competitorGap: false,
    limit: 2,
  };
  const first = await loadAiEvidenceBatch(input, 30000);
  const second = await loadAiEvidenceBatch(
    { ...input, cursor: first.nextCursor },
    30000,
  );
  const last = await loadAiEvidenceBatch(
    { ...input, cursor: second.nextCursor },
    30000,
  );
  expect(
    [...first.answers, ...second.answers, ...last.answers].map(
      (a) => a.answerMarkdown,
    ),
  ).toEqual(["Daily:", "Daily:", markdown, markdown, markdown]);
  expect(last.nextCursor).toBeNull();
  await testDb.client.execute(
    "UPDATE ai_observations SET methodology='brightdata' WHERE prompt_id='prompt-0'",
  );
  await expect(
    loadAiEvidenceBatch({ ...input, cursor: first.nextCursor }, 30000),
  ).rejects.toMatchObject({ reason: "ANSWER_CURSOR_STALE" });
});

it("pages complete conversations by bytes without skipping oversized answers", async () => {
  const runId = await seedRun("manual", [
    { markdown: "Primera respuesta" },
    { markdown: "💪".repeat(3000) },
    { failed: "Provider unavailable" },
  ]);
  await seedFollowup(testDb.client, `${runId}:prompt-0`, "Explicación");
  const input = {
    ...query,
    runId,
    includeHistory: false,
    competitorGap: false,
  };
  const budget = 10000;
  const first = await loadAiEvidenceBatch(input, budget);
  expect(first.answers).toMatchObject([
    {
      answerMarkdown: "Primera respuesta",
      followup: { answerMarkdown: "Explicación" },
    },
  ]);
  const second = await loadAiEvidenceBatch(
    { ...input, cursor: first.nextCursor },
    budget,
  );
  expect(second.deferredAnswerIds).toEqual([`${runId}:prompt-1`]);
  const last = await loadAiEvidenceBatch(
    { ...input, cursor: second.nextCursor },
    budget,
  );
  expect(last.answers).toMatchObject([{ observation: { status: "failed" } }]);
  expect(last.nextCursor).toBeNull();
  for (const page of [first, second, last])
    expect(
      new TextEncoder().encode(JSON.stringify(page)).length,
    ).toBeLessThanOrEqual(budget);
});
it("rejects cross-project runs and batch cursors reused with changed filters", async () => {
  const runId = await seedRun("manual", [
    { markdown: "first" },
    { markdown: "second" },
  ]);
  const input = {
    ...query,
    runId,
    includeHistory: false,
    competitorGap: false,
    limit: 1,
  };
  const first = await loadAiEvidenceBatch(input, 30000);
  await expect(
    loadAiEvidenceBatch({ ...input, projectId: "another" }, 30000),
  ).rejects.toMatchObject({ reason: "RUN_NOT_FOUND" });
  await expect(
    loadAiEvidenceBatch(
      { ...input, branded: "neutral", cursor: first.nextCursor },
      30000,
    ),
  ).rejects.toMatchObject({ reason: "ANSWER_CURSOR_STALE" });
});

it("requires a fresh page when a pending explanation finishes", async () => {
  const runId = await seedRun("manual", [
    { markdown: "first" },
    { markdown: "second" },
  ]);
  const input = {
    ...query,
    runId,
    includeHistory: false,
    competitorGap: false,
    limit: 1,
  };
  await seedFollowup(testDb.client, `${runId}:prompt-0`, null);
  const first = await loadAiEvidenceBatch(input, 30000);
  await testDb.client.execute(
    "UPDATE ai_followups SET status='completed', answer_markdown='Explanation'",
  );
  await expect(
    loadAiEvidenceBatch({ ...input, cursor: first.nextCursor }, 30000),
  ).rejects.toMatchObject({ reason: "ANSWER_CURSOR_STALE" });
});

async function saveConversation(initial: AiCitation[], second: AiCitation[]) {
  const runId = await seedRun("manual", [{}]);
  const observationId = runId + ":prompt-0";
  await seedFollowup(testDb.client, observationId, null);
  await testDb.client.execute(
    "UPDATE ai_observations SET engine='gemini_api', methodology='openrouter'",
  );
  await saveAiAnswer(
    observationId,
    { ...normalizeAiAnswer("Respuesta", []), consultedSources: initial },
    [own],
  );
  await conversations.saveFollowup(
    observationId,
    {
      status: "completed",
      modelVerification: "verified",
      answerMarkdown: "Explicación",
    },
    [],
    {
      step: 2,
      patch: { finalizedAt: "2026-09-05" },
      consulted: consultedPages(second),
    },
  );
  return observationId;
}

it("keeps consulted pages separate from brand citations across both turns", async () => {
  const page = {
    url: "https://openseo.so/review",
    domain: "openseo.so",
    title: null,
    position: 1,
  };
  const observationId = await saveConversation(
    [page],
    [{ ...page, url: "https://openseo.so/other" }],
  );
  const saved = await loadAiAnswer({ projectId, observationId });
  expect(saved).toMatchObject({
    consultedSources: [{ value: page.url, title: null, position: 1 }],
    sources: [],
    followup: {
      sources: [],
      consultedSources: [{ value: "https://openseo.so/other" }],
    },
  });
  expect(saved.observation.brands.find((brand) => brand.own)?.cited).toBe(
    false,
  );
  await testDb.client.execute(
    "UPDATE ai_followups SET model_verification='mismatch'",
  );
  const hidden = await loadAiAnswer({ projectId, observationId });
  expect(hidden.followup?.consultedSources).toBeUndefined();
});

it("recovers every consulted page across a tool budget smaller than the source lists", async () => {
  const consultedSources = Array.from({ length: 80 }, (_, i) => ({
    url: "https://example.com/" + i,
    domain: "example.com",
    title: "Página".repeat(90),
    position: i + 1,
  }));
  const observationId = await saveConversation(
    consultedSources,
    consultedSources,
  );
  const pages = [];
  let cursor: string | null | undefined;
  do {
    const page = await loadAiAnswer(
      { projectId, observationId, cursor },
      { maxPageChars: 30000 },
    );
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(30000);
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor && pages.length < 10);
  expect(cursor).toBeNull();
  const urls = consultedSources.map((s) => s.url);
  expect(pages.flatMap((p) => p.consultedSources?.map((s) => s.value))).toEqual(
    urls,
  );
  expect(
    pages.flatMap((p) => p.followup?.consultedSources?.map((s) => s.value)),
  ).toEqual(urls);
  expect(pages.map((p) => p.answerMarkdown).join("")).toBe("Respuesta");
});
