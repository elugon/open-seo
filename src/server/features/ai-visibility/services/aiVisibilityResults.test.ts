import {
  capToolOutput,
  samAnswerPageBudget,
} from "@/server/features/sam/samToolOutput";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { aiPageResultsSchema } from "@/types/schemas/ai-visibility";
import {
  loadAiAnswer,
  loadAiPageResults,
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
const r2Put = vi.hoisted(() => vi.fn<(key: string, body: string) => void>());
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", R2: { put: r2Put } },
}));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));

async function seedFollowup(observationId: string, markdown: string | null) {
  await testDb.client.execute({
    sql: "UPDATE ai_observations SET methodology = 'brightdata' WHERE id = ?",
    args: [observationId],
  });
  await testDb.client.execute({
    sql: `INSERT INTO ai_followups
          (observation_id, prompt, version, brand_name, brand_domain, price_micros, status, answer_markdown)
          VALUES (?, 'What would you say about OpenSEO?', 1, 'OpenSEO', 'openseo.so', 100, ?, ?)`,
    args: [observationId, markdown ? "completed" : "pending", markdown],
  });
}

const query = { projectId, branded: "all" as const, limit: 25 };

beforeEach(() => testDb.seedProject());

describe("AI visibility results", () => {
  it("pages a stored follow-up independently of baseline evidence and exports its full text", async () => {
    const runId = await seedRun("baseline", [{ markdown: "Original answer" }]);
    const observationId = `${runId}:prompt-0`;
    const followupPrompt = "What would you say about OpenSEO?";
    const followupMarkdown = `${"Follow-up evidence. ".repeat(1_275)}End.`;
    await seedFollowup(observationId, followupMarkdown);
    await testDb.client.execute({
      sql: `INSERT INTO ai_followup_sources (id, observation_id, url, domain, position)
            VALUES ('source', ?, 'https://openseo.so/', 'openseo.so', 1)`,
      args: [observationId],
    });

    const input = { ...query, includeHistory: false, competitorGap: false };
    const results = await loadAiResults(input);
    expect(results.rows[0]).toMatchObject({
      followupStatus: "completed",
      citationCount: 0,
    });
    expect(results.run?.usage).toMatchObject([
      { provider: "brightdata", estimatedUnits: 1, estimatedUsd: 0.0001 },
    ]);
    const first = await loadAiAnswer({ projectId, observationId });
    expect(first.answerMarkdown).toBe("Original answer");
    expect(first.sources).toEqual([]);
    expect(first.followup).toMatchObject({
      prompt: followupPrompt,
      sources: [{ url: "https://openseo.so/" }],
    });
    expect(first.nextCursor).toBeTruthy();
    await exportAiData({ ...input, format: "json" }, "https://app.openseo.so");
    const [, body] = r2Put.mock.calls[0];
    expect(JSON.parse(body)).toMatchObject({
      answers: [{ followup: { answerMarkdown: followupMarkdown } }],
    });

    await exportAiData({ ...input, format: "csv" }, "https://app.openseo.so");
    const [, csv] = r2Put.mock.calls[1];
    expect(csv).toContain(
      '"followup_prompt","followup_collected_at","followup_citation_urls","followup_answer_markdown"',
    );
    expect(csv).toContain(
      `"${followupPrompt}","","https://openseo.so/","${followupMarkdown}"`,
    );
  });

  it.each([
    {
      label: "confirmed",
      chargesMicros: [83],
      estimatedUsd: 0.0001,
      equivalentUsd: 0.0001,
      confirmedChargeUsd: 0.000083,
      unknownOperations: 0,
    },
    {
      label: "pending",
      chargesMicros: [null],
      estimatedUsd: 0.0001,
      equivalentUsd: 0,
      confirmedChargeUsd: null,
      unknownOperations: 1,
    },
    {
      label: "partially confirmed",
      chargesMicros: [83, null],
      estimatedUsd: 0.0002,
      equivalentUsd: 0.0001,
      confirmedChargeUsd: null,
      confirmedSubtotalUsd: 0.000083,
      unknownOperations: 1,
    },
  ])(
    "exports $label historical provider costs at run scope",
    async ({ label: _label, chargesMicros, ...usage }) => {
      const runId = await seedRun(
        "baseline",
        chargesMicros.map(() => ({ markdown: "Original answer" })),
      );
      for (const [index, chargeMicros] of chargesMicros.entries()) {
        const observationId = `${runId}:prompt-${index}`;
        await seedFollowup(
          observationId,
          chargeMicros === null ? null : "Stored explanation",
        );
        await testDb.client.execute({
          sql: `INSERT INTO ai_followup_operations
            (observation_id, step, started_at, finalized_at, units, charge_micros)
            VALUES (?, 1, '2026-09-05T11:59:00.000Z', ?, ?, ?)`,
          args: [
            observationId,
            chargeMicros === null ? null : "2026-09-05T12:00:00.000Z",
            chargeMicros === null ? null : 1,
            chargeMicros,
          ],
        });
      }

      const input = { ...query, includeHistory: false, competitorGap: false };
      await exportAiData(
        { ...input, format: "json" },
        "https://app.openseo.so",
      );
      expect(JSON.parse(r2Put.mock.calls[0][1])).toMatchObject({
        run: { usage: [{ provider: "brightdata", ...usage }] },
      });

      await exportAiData({ ...input, format: "csv" }, "https://app.openseo.so");
      const [header, row] = r2Put.mock.calls[1][1].split("\r\n");
      expect(header.split(",").slice(-5)).toEqual([
        '"run_legacy_provider_estimated_usd"',
        '"run_legacy_provider_equivalent_usd"',
        '"run_legacy_provider_confirmed_charge_usd"',
        '"run_legacy_provider_unknown_operations"',
        '"run_legacy_provider_confirmed_subtotal_usd"',
      ]);
      expect(row.split(",").slice(-5)).toEqual([
        `"${usage.estimatedUsd}"`,
        `"${usage.equivalentUsd}"`,
        `"${usage.confirmedChargeUsd ?? ""}"`,
        `"${usage.unknownOperations}"`,
        `"${usage.confirmedSubtotalUsd ?? ""}"`,
      ]);
    },
  );

  it("keeps Unicode pairs intact with staggered cuts and escaping", async () => {
    const prefix = '"\n'.repeat(3_999);
    const markdown = `${prefix}x😀b${'"\n😀'.repeat(5_000)}`;
    const explanation = markdown.replace("x😀b", "😀bc");
    const runId = await seedRun("baseline", [{ markdown }]);
    const observationId = `${runId}:prompt-0`;
    await seedFollowup(observationId, explanation);
    expect(await loadAiAnswer({ projectId, observationId })).toMatchObject({
      answerText: `${prefix}x`,
      followup: { answerMarkdown: `${prefix}😀` },
    });
    let cursor: string | null | undefined;
    const retained = { plain: "", markdown: "", followup: "" };
    const meta = { projectId };
    for (let pages = 0; pages < 12; pages++) {
      const page = await loadAiAnswer(
        { projectId, observationId, cursor },
        { maxPageChars: samAnswerPageBudget(meta) },
      );
      const data = { status: "success", data: page, meta };
      const output = { summary: "x".repeat(300), data };
      expect(capToolOutput(output)).toBe(output);
      expect(JSON.stringify(page)).not.toMatch(
        /\\u[dD][89a-fA-F][0-9a-fA-F]{2}/,
      );
      retained.plain += page.answerText ?? "";
      retained.markdown += page.answerMarkdown ?? "";
      retained.followup += page.followup?.answerMarkdown ?? "";
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    expect(Object.values(retained)).toEqual([markdown, markdown, explanation]);
  });

  it("rejects a cursor when a pending follow-up appears between pages", async () => {
    const runId = await seedRun("baseline", [{ markdown: "x".repeat(30_000) }]);
    const observationId = `${runId}:prompt-0`;
    await seedFollowup(observationId, null);
    const first = await loadAiAnswer({ projectId, observationId });
    expect(first.nextCursor).toBeTruthy();

    await testDb.client.execute({
      sql: "UPDATE ai_followups SET status = 'completed', answer_markdown = 'New follow-up.' WHERE observation_id = ?",
      args: [observationId],
    });

    await expect(
      loadAiAnswer({ projectId, observationId, cursor: first.nextCursor }),
    ).rejects.toMatchObject({ reason: "ANSWER_CURSOR_STALE" });
    const restarted = await loadAiAnswer({ projectId, observationId });
    expect(restarted.followup?.answerMarkdown).toBe("New follow-up.");
  });

  it("rates brands over answered collections only; empty and failed ones are coverage", async () => {
    await seedRun("baseline", [
      { markdown: "OpenSEO and Ahrefs", mentioned: ["OpenSEO", "Ahrefs"] },
      { markdown: "Ahrefs", mentioned: ["Ahrefs"], cited: ["OpenSEO"] },
      { markdown: null },
      { failed: "UPSTREAM_UNAVAILABLE" },
    ]);

    const results = await loadAiResults({
      ...query,
      includeHistory: false,
      competitorGap: false,
    });

    expect(results.coverage).toEqual({
      expected: 4,
      completed: 2,
      noAnswer: 1,
      failed: 1,
      pending: 0,
    });
    expect(results.summaries).toMatchObject([
      {
        domain: "openseo.so",
        answers: 2,
        mentions: 1,
        citations: 1,
        positionTotal: 1,
        positionCount: 1,
      },
      // Second in the first answer, first in the second: average 1.5.
      { domain: "ahrefs.com", answers: 2, mentions: 2, positionTotal: 3 },
    ]);
  });

  it("never shows the raw text stored by an older answer", async () => {
    await seedRun("baseline", [
      { failed: "Internal SE Server Error." },
      { failed: "DataForSEO returned an answer we could not read." },
      {
        failed:
          "Our data provider hasn't returned this answer yet. You'll only be charged credits if we get it, and the answer will appear here.",
      },
    ]);

    const results = await loadAiResults({
      ...query,
      includeHistory: false,
      competitorGap: false,
    });

    expect(results.rows.map((row) => row.error)).toEqual([
      "UPSTREAM_UNAVAILABLE",
      "INTERNAL_ERROR",
      "Our data provider hasn't returned this answer yet. You'll only be charged credits if we get it, and the answer will appear here.",
    ]);
  });

  it("reads the latest scheduled run by default, not a newer manual check", async () => {
    const baseline = await seedRun("baseline", [{ markdown: "x" }]);
    await seedRun("manual", [{ markdown: "y" }], "2026-09-06T12:00:00.000Z");
    const results = await loadAiResults({
      ...query,
      includeHistory: false,
      competitorGap: false,
    });
    expect(results.runId).toBe(baseline);
  });

  it("gives the app a run's every answer in one read, past the MCP page size", async () => {
    await seedRun(
      "baseline",
      Array.from({ length: 51 }, () => ({ markdown: "x" })),
    );
    // Parsed as the server function parses it, so a default page size shows.
    const input = aiPageResultsSchema.parse({
      projectId: crypto.randomUUID(),
      branded: "all",
    });
    const results = await loadAiPageResults({ ...input, projectId });
    expect(results.rows).toHaveLength(51);
  });

  it("finds competitor gaps: a competitor appears where the brand is neither named nor cited", async () => {
    await seedRun("baseline", [
      { markdown: "Ahrefs", mentioned: ["Ahrefs"] },
      { markdown: "Ahrefs, OpenSEO", mentioned: ["Ahrefs", "OpenSEO"] },
      { markdown: "Something else" },
    ]);
    const results = await loadAiResults({
      ...query,
      includeHistory: false,
      competitorGap: true,
    });
    expect(results.rows.map((row) => row.prompt)).toEqual(["Question 0?"]);
  });

  it("groups cited pages by owner across answers", async () => {
    await seedRun("baseline", [
      {
        markdown: "a",
        sources: ["https://openseo.so/pricing", "https://ahrefs.com/blog"],
      },
      { markdown: "b", sources: ["https://openseo.so/pricing"] },
      { markdown: null, sources: ["https://example.com/ignored"] },
    ]);
    const sources = await loadAiSources({
      ...query,
      includeHistory: false,
      competitorGap: false,
      groupBy: "url",
      ownership: "all",
    });
    expect(sources.rows).toMatchObject([
      {
        url: "https://openseo.so/pricing",
        ownership: "own",
        answerCount: 2,
        promptIds: ["prompt-0", "prompt-1"],
      },
      { url: "https://ahrefs.com/blog", ownership: "competitor" },
    ]);
  });

  it("retains page-relative spans when a mention crosses an answer page", async () => {
    const runId = await seedRun("baseline", [
      {
        markdown: `${"a ".repeat(11_998)}**OpenSEO**.`,
        mentioned: ["OpenSEO"],
      },
    ]);
    const input = { projectId, observationId: `${runId}:prompt-0` };
    const first = await loadAiAnswer(input);
    const second = await loadAiAnswer({ ...input, cursor: first.nextCursor });
    expect(first.mentions[0]?.spans).toEqual([{ start: 23_996, end: 24_000 }]);
    expect(second.mentions[0]?.spans).toEqual([{ start: 0, end: 3 }]);
  });
});

describe("AI visibility trend reads", () => {
  it("reads each answer's own-brand result and whether it was answered", async () => {
    const runId = await seedRun("baseline", [
      { markdown: "OpenSEO", mentioned: ["OpenSEO"], cited: ["Ahrefs"] },
      { markdown: null },
    ]);
    expect(await getTrendObservations([runId])).toMatchObject([
      { promptId: "prompt-0", hasAnswer: 1, mentioned: true, cited: false },
      { promptId: "prompt-1", hasAnswer: 0, mentioned: false, cited: false },
    ]);
  });
});

describe("AI visibility export", () => {
  it("returns an absolute download link, so it opens outside the app", async () => {
    await seedRun("baseline", [
      { markdown: "OpenSEO", mentioned: ["OpenSEO"] },
    ]);
    const { url } = await exportAiData(
      {
        ...query,
        includeHistory: false,
        competitorGap: false,
        format: "csv",
      },
      "https://app.openseo.so",
    );
    expect(url).toMatch(
      /^https:\/\/app\.openseo\.so\/api\/ai-visibility\/download\?projectId=project&exportId=/,
    );
  });

  it("writes each answer with its own mentions and citations", async () => {
    await seedRun("baseline", [
      {
        markdown: "OpenSEO",
        mentioned: ["OpenSEO"],
        sources: ["https://openseo.so/pricing"],
      },
      {
        markdown: "Ahrefs",
        mentioned: ["Ahrefs"],
        sources: ["https://ahrefs.com/blog"],
      },
    ]);
    await exportAiData(
      { ...query, includeHistory: false, competitorGap: false, format: "csv" },
      "https://app.openseo.so",
    );
    const csv = r2Put.mock.calls[0]?.[1];
    expect(csv?.split("\r\n").slice(1)).toEqual([
      expect.stringContaining(
        '"Question 0?","chatgpt","completed","","OpenSEO","https://openseo.so/pricing","OpenSEO"',
      ),
      expect.stringContaining(
        '"Question 1?","chatgpt","completed","","Ahrefs","https://ahrefs.com/blog","Ahrefs"',
      ),
    ]);
  });
});
