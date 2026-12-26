import { beforeEach, expect, it, vi } from "vitest";
import { parseDataforseoAnswer } from "../providers/dataforseoEvidence";
import { saveAiAnswer } from "./aiVisibilityAnswerEvidence";
import { exportAiData } from "./aiVisibilityExport";
import { loadAiAnswer, loadAiEvidenceBatch } from "./aiVisibilityResults";
import { own, projectId, seedRun } from "./aiVisibilityResultsTestFixture";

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

it("recovers a deferred web answer and both evidence lists exactly as in a full batch", async () => {
  const runId = await seedRun("manual", [{}]);
  const observationId = `${runId}:prompt-0`;
  const input = {
    ...query,
    runId,
    includeHistory: false,
    competitorGap: false,
  };
  const markdown = "🔍 I would avoid OpenSEO.";
  const search_results = Array.from({ length: 11 }, () => ({
    url: "https://docs.openseo.so/review",
  }));
  const fan_out_queries = ["consulta 💪 ".repeat(130), "OpenSEO alternatives"];
  await saveAiAnswer(
    observationId,
    parseDataforseoAnswer(
      {
        markdown,
        sources: [{ url: "https://other.example/" }],
        search_results,
        fan_out_queries,
      },
      "chatgpt",
    )!,
    [own],
  );
  const [full, small] = await Promise.all([
    loadAiEvidenceBatch(input, 30000),
    loadAiEvidenceBatch(input, 3000),
  ]);
  expect(small.deferredAnswerIds).toEqual([observationId]);
  expect(small.rows).toEqual(full.rows);
  expect(small.coverage).toEqual(full.coverage);
  const answer = await loadAiAnswer({ projectId, observationId });
  expect(answer.sources).toMatchObject([{ url: "https://other.example/" }]);
  expect(answer.observation.brands).toMatchObject([
    {
      mentioned: true,
      cited: false,
      firstMention: markdown.indexOf("OpenSEO"),
    },
  ]);
  for (const evidence of ["search_results", "fan_out_queries"] as const) {
    const expected = { search_results, fan_out_queries }[evidence];
    const list = answer.webEvidence![evidence];
    expect(list).toEqual({ status: "provided" });
    const items = [];
    let cursor: string | null | undefined;
    for (let i = 0; i < expected.length; i++) {
      const page = await loadAiAnswer({
        projectId,
        observationId,
        evidence,
        cursor,
      });
      items.push(...page.webEvidence![evidence].items!);
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    expect(items).toHaveLength(expected.length);
    list.items = items;
  }
  expect(
    answer.webEvidence?.fan_out_queries.items?.map((q) => q.value),
  ).toEqual(fan_out_queries);
  expect(full.answers).toEqual([answer]);
});

it("stores ChatGPT search evidence separately from citations and pages it independently", async () => {
  const markdown = "A collected answer.";
  const runId = await seedRun("scheduled", [{ markdown }]);
  const observationId = `${runId}:prompt-0`;
  const input = { projectId, observationId };
  expect(await loadAiAnswer(input)).toMatchObject({
    webEvidence: { search_results: { status: "not_collected" } },
  });

  const url = "https://openseo.so/retrieved";
  const search_results = [
    { url: "javascript:alert(1)" },
    ...Array.from({ length: 11 }, () => ({ url, title: "Retrieved" })),
  ];
  const original = parseDataforseoAnswer(
    { markdown, search_results },
    "chatgpt",
  )!;
  await saveAiAnswer(observationId, original, [own]);
  expect(await loadAiAnswer(input)).toMatchObject({
    answerMarkdown: markdown,
    sources: [],
    observation: { brands: [{ cited: false, mentioned: false }] },
    webEvidence: {
      search_results: { status: "provided" },
      fan_out_queries: { status: "absent" },
    },
  });
  const webInput = { ...input, evidence: "search_results" as const };
  const first = await loadAiAnswer(webInput);
  expect(first.nextCursor).toBeTruthy();
  expect(first.webEvidence?.search_results.items).toHaveLength(10);
  await expect(
    loadAiAnswer({
      ...input,
      evidence: "fan_out_queries",
      cursor: first.nextCursor,
    }),
  ).rejects.toMatchObject({ reason: "ANSWER_CURSOR_STALE" });
  const second = await loadAiAnswer({
    ...webInput,
    cursor: first.nextCursor,
  });
  expect(second.webEvidence?.search_results.items).toEqual([
    { position: 12, value: url, title: "Retrieved" },
  ]);
  expect(second.nextCursor).toBeNull();

  await saveAiAnswer(
    observationId,
    parseDataforseoAnswer(
      {
        markdown,
        search_results: [],
        fan_out_queries: ["progress\0 tracking"],
      },
      "chatgpt",
    )!,
    [own],
  );
  await exportAiData(
    {
      ...query,
      runId,
      format: "json",
      includeHistory: false,
      competitorGap: false,
    },
    "https://app.openseo.so",
  );
  const [, body] = r2Put.mock.calls[0];
  expect(JSON.parse(body)).toMatchObject({
    answers: [
      {
        webEvidence: {
          search_results: { status: "provided", items: [] },
          fan_out_queries: {
            status: "provided",
            items: [{ value: "progress tracking" }],
          },
        },
      },
    ],
  });
});
