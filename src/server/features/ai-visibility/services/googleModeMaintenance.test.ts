import { beforeEach, expect, it, vi } from "vitest";
import { executeGoogleMode, simulateGoogleMode } from "./googleModeMaintenance";
import type { RepairSql } from "../repositories/googleModeRepairRepository";
import {
  loadAiAnswer,
  loadAiEvidenceBatch,
  loadAiResults,
  loadAiSources,
} from "./aiVisibilityResults";
import { exportAiData } from "./aiVisibilityExport";
import { getTrendObservations } from "../repositories/aiVisibilityTrendRepository";
import { projectId, seedRun } from "./aiVisibilityResultsTestFixture";

const { testDb } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } = await import("../aiVisibilityTestDb");
  return { testDb: await createAiVisibilityTestDb() };
});
const put = vi.hoisted(() => vi.fn<(key: string, body: string) => void>());
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", R2: { put } },
}));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));
const { client } = testDb;
const db: RepairSql = {
  dialect: "d1",
  read: async (sql, args) => (await client.execute({ sql, args })).rows,
  async runBatch(statements) {
    await client.batch(statements, "write");
  },
};
const scope = {
  project: projectId,
  target: "local",
  through: "2026-10-01T00:00:00.000Z",
};
const dry = () => simulateGoogleMode(db, scope);
const apply = (
  file: unknown,
  action: "apply" | "rollback" = "apply",
  connection = db,
) =>
  executeGoogleMode(connection, scope, file, {
    action,
    offset: 0,
    limit: 20,
    onProgress: vi.fn(),
  });
const raw =
  "📱 [Inicio del resaltado] OpenSEO[OpenSEO](https://other.example/) [Fin del resaltado] y Ahrefs";
const answerText = "📱 OpenSEO y Ahrefs";
const input = {
  projectId,
  branded: "all" as const,
  includeHistory: false,
  competitorGap: false,
  limit: 1,
};

beforeEach(() => testDb.seedProject());
async function seed() {
  const runId = await seedRun("manual", [
    {
      markdown: raw,
      mentioned: ["Ahrefs"],
      sources: ["https://other.example/"],
    },
    { markdown: "Second" },
  ]);
  await client.executeMultiple(`
    UPDATE ai_runs SET completed_at=created_at,status='partial';
    UPDATE ai_prompts SET archived=1;
    UPDATE ai_observations SET engine='google_ai_mode',collected_at='2026-09-05T12:00:00.000Z';
    UPDATE ai_matches SET first_mention=${"📱 [Inicio del resaltado] OpenSEOOpenSEO [Fin del resaltado] y ".length} WHERE mentioned=1;
  `);
  return { runId, observationId: runId + ":prompt-0", projectId };
}

it("switches all historical evidence together, invalidates a batch cursor and reverses the correction", async () => {
  const id = await seed();
  const query = { ...input, runId: id.runId };
  const page = await loadAiEvidenceBatch(query, 30000);
  const report = await dry();
  expect(report.counts).toMatchObject({ unchanged: 1, candidate: 1 });
  expect(JSON.stringify(report)).not.toContain("other.example");
  expect((await loadAiAnswer(id)).answerMarkdown).toBe(raw);
  expect(
    (await loadAiResults({ ...query, competitorGap: true })).totalCount,
  ).toBe(1);
  expect((await apply(report)).written).toBe(1);
  await expect(
    loadAiEvidenceBatch({ ...query, cursor: page.nextCursor }, 30000),
  ).rejects.toMatchObject({ reason: "ANSWER_CURSOR_STALE" });
  expect(
    (await loadAiResults({ ...query, competitorGap: true })).totalCount,
  ).toBe(0);
  const answer = await loadAiAnswer(id);
  expect(answer.answerText).toBe(answerText);
  expect(answer.observation.brands).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        own: true,
        mentioned: true,
        firstMention: 3,
        cited: false,
      }),
      expect.objectContaining({
        own: false,
        mentioned: true,
        firstMention: answerText.indexOf("Ahrefs"),
      }),
    ]),
  );
  expect((await loadAiEvidenceBatch(query, 30000)).answers[0]).toEqual(answer);
  expect(await getTrendObservations([id.runId])).toContainEqual(
    expect.objectContaining({ mentioned: true, cited: false }),
  );
  for (const groupBy of ["url", "domain"] as const) {
    const data = await loadAiSources({ ...query, ownership: "all", groupBy });
    expect(data.rows[0]).toMatchObject({
      answerCount: 1,
      domain: "other.example",
    });
  }
  for (const format of ["json", "csv"] as const) {
    await exportAiData({ ...query, format }, "https://example.org");
    expect(put.mock.calls.at(-1)?.[1]).toContain(answerText);
  }
  expect((await dry()).entries).toHaveLength(0);
  expect((await apply(report)).written).toBe(0);
  expect((await apply(report, "rollback")).written).toBe(1);
  expect(await dry()).toEqual(report);
});

it("skips incomplete or unsupported rows and continues with historical identities only", async () => {
  await seed();
  await client.executeMultiple(
    "UPDATE projects SET name='Renamed'; UPDATE ai_observations SET methodology='serpapi' WHERE prompt_id='prompt-1'",
  );
  expect((await dry()).counts).toMatchObject({ candidate: 1, skipped: 1 });
  await client.execute("UPDATE ai_matches SET own=0 WHERE own=1");
  expect((await dry()).omitted.map((x) => x.reason)).toEqual([
    "incomplete_brands",
    "unsupported_provider",
  ]);
});

it("rejects the wrong project and refuses rollback over newer evidence", async () => {
  await seed();
  const report = await dry();
  await expect(apply({ ...report, project: "other" })).rejects.toThrow(
    "Wrong repair target",
  );
  await apply(report);
  await client.execute("UPDATE ai_sources SET title='Edited'");
  await expect(apply(report, "rollback")).rejects.toThrow(
    "changed since simulation",
  );
});

it.each(["concurrent edit", "missed update"])(
  "rolls the batch back after a %s",
  async (problem) => {
    const id = await seed();
    const before = await loadAiAnswer(id);
    const report = await dry();
    const concurrent: RepairSql = {
      ...db,
      async runBatch(statements) {
        if (problem === "concurrent edit")
          await client.execute("UPDATE ai_sources SET title='Edited'");
        else statements[1].args[3] = "missing";
        await db.runBatch(statements);
      },
    };
    await expect(apply(report, "apply", concurrent)).rejects.toThrow(
      /malformed JSON/i,
    );
    const after = await loadAiAnswer(id);
    expect(after.answerMarkdown).toBe(raw);
    expect(after.observation.brands).toEqual(before.observation.brands);
  },
);

it("omits a missing linked source even when none of the tracked brands owns it", async () => {
  await seed();
  await client.execute("DELETE FROM ai_sources");
  expect((await dry()).omitted).toMatchObject([
    { reason: "missing_linked_source" },
  ]);
});

it("uses the same inclusive UTC cutoff for inventory and execution with or without milliseconds", async () => {
  await seed();
  const through = "2026-09-05T12:00:00Z";
  const cutoff = "2026-09-05T12:00:00.000Z";
  const inventory = (date: string) =>
    simulateGoogleMode(db, { ...scope, through: date });
  const exact = await inventory(through);
  expect(exact.through).toBe(cutoff);
  expect(exact.entries).toHaveLength(1);
  expect(exact).toEqual(await inventory(cutoff));

  await client.execute(
    "UPDATE ai_runs SET created_at='2026-09-05T12:00:00.500Z'",
  );
  expect((await inventory(through)).total).toBe(0);
  expect((await inventory(cutoff)).total).toBe(0);
  const later = await dry();
  expect(later.entries).toHaveLength(1);
  await expect(apply({ ...later, through })).rejects.toThrow("out-of-scope");
});

it("scopes the pilot by market, project, date and run before paging", async () => {
  const { runId } = await seed();
  const market = { locationCode: 2840, languageCode: "en" };
  const report = await simulateGoogleMode(db, { ...scope, run: runId, market });
  expect(report.total).toBe(2);
  for (const outside of [
    { market: { ...market, languageCode: "es" } },
    { market: { ...market, locationCode: 2724 } },
    { project: "different" },
    { run: "different" },
    { through: "2025-01-01T00:00:00.000Z" },
  ])
    expect((await simulateGoogleMode(db, { ...scope, ...outside })).total).toBe(
      0,
    );
  await expect(
    apply({ ...report, market: { ...market, locationCode: 2724 } }),
  ).rejects.toThrow("out-of-scope");
});

it("restarts paged competitor gaps and their grouped sources when an answer leaves the filter", async () => {
  const { runId } = await seed();
  await client.executeMultiple(`
    UPDATE ai_matches SET mentioned=1,first_mention=0 WHERE own=0 AND observation_id LIKE '%:prompt-1';
    UPDATE ai_observations SET answer_markdown='Ahrefs' WHERE prompt_id='prompt-1';
    INSERT INTO ai_sources(id,observation_id,url,domain,position)
    SELECT 'extra',id,'https://second.example/','second.example',1 FROM ai_observations WHERE prompt_id='prompt-1';
  `);
  const query = { ...input, runId, competitorGap: true };
  const sourceQuery = {
    ...query,
    groupBy: "domain" as const,
    ownership: "all" as const,
  };
  const first = await loadAiResults(query);
  const sources = await loadAiSources(sourceQuery);
  expect(
    (await loadAiResults({ ...query, cursor: first.nextCursor })).rows[0]
      .promptId,
  ).toBe("prompt-1");
  await apply(await dry());
  await expect(
    loadAiResults({ ...query, cursor: first.nextCursor }),
  ).rejects.toMatchObject({ reason: "ANSWER_CURSOR_STALE" });
  await expect(
    loadAiSources({ ...sourceQuery, cursor: sources.nextCursor }),
  ).rejects.toMatchObject({ reason: "ANSWER_CURSOR_STALE" });
});
