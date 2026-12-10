import { beforeEach, expect, it, vi } from "vitest";
import { parseDataforseoAnswer } from "../providers/dataforseoEvidence";
import { saveAiAnswer } from "./aiVisibilityAnswerEvidence";
import { exportAiData } from "./aiVisibilityExport";
import { loadAiAnswer } from "./aiVisibilityResults";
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
