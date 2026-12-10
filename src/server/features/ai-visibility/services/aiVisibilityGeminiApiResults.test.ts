import { z } from "zod";
import { beforeEach, expect, it, vi } from "vitest";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { configuration } from "./aiVisibilityTestFixtures";
import { exportAiData } from "./aiVisibilityExport";
import { loadAiAnswer, loadAiResults } from "./aiVisibilityResults";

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
const projectId = "project";
const query = { projectId, branded: "all" as const, limit: 25 };

beforeEach(() => testDb.seedProject());

it.each([
  [
    "gemini_api",
    "geminiApi",
    "google/gemini-3.8-flash-20260902",
    "Google AI Studio",
  ],
  ["openai_api", "openaiApi", "openai/gpt-5-mini-2025-08-07", "OpenAI"],
] as const)(
  "keeps %s out of web coverage and reads verified evidence and charges",
  async (engine, progressKey, model, provider) => {
    const createdAt = "2026-09-05T12:00:00.000Z";
    const runId = "mixed-run";
    await repo.saveConfiguration(
      configuration({
        engines: ["chatgpt"],
        prompts: [{ text: "¿Qué herramientas existen?" }],
      }),
    );
    const config = await repo.getConfiguration(projectId);
    if (!config) throw new Error("Missing test tracker");
    const promptId = config.prompts[0].id;
    await repo.createRun(
      {
        id: runId,
        trackerId: config.tracker.id,
        projectId,
        trigger: "baseline",
        status: "completed",
        locationCode: 2724,
        languageCode: "es",
        createdAt,
      },
      [
        {
          id: "web-observation",
          runId,
          promptId,
          engine: "chatgpt",
          branded: false,
          status: "completed",
          answerMarkdown: "Respuesta web",
        },
      ],
    );
    await testDb.client.execute({
      sql: `INSERT INTO ai_matches
        (id, observation_id, name, domain, own, mentioned, cited)
        VALUES ('own-match', 'web-observation', 'OpenSEO', 'openseo.so', 1, 0, 0)`,
    });
    const observationId = `${runId}:gemini-api`;
    await testDb.client.execute({
      sql: `INSERT INTO ai_observations
            (id, run_id, prompt_id, engine, methodology, branded, status, answer_markdown)
            VALUES (?, ?, ?, ?, 'openrouter', 0, 'completed', 'Respuesta API')`,
      args: [observationId, runId, promptId, engine],
    });
    await testDb.client.execute({
      sql: `INSERT INTO ai_followups
            (observation_id, prompt, version, brand_name, brand_domain, price_micros, status,
             answer_markdown, model_verification, original_model, original_model_provider, followup_model, followup_model_provider)
            VALUES (?, '¿Qué evidencia usaste?', 1, 'OpenSEO', 'openseo.so', 25000, 'completed',
                    'Explicación literal', 'verified', ?, ?, ?, ?)`,
      args: [observationId, model, provider, model, provider],
    });
    await testDb.client.execute({
      sql: `INSERT INTO ai_followup_operations
            (observation_id, step, context_json, started_at, finalized_at, units, charge_micros)
            VALUES (?, 1, 'private-replay', '2026-09-05', '2026-09-05', 1, 2000),
                   (?, 2, NULL, '2026-09-05', '2026-09-05', 1, 1000)`,
      args: [observationId, observationId],
    });
    const input = {
      ...query,
      runId,
      includeHistory: false,
      competitorGap: false,
    };
    const web = await loadAiResults(input);
    expect(web.rows.map((row) => row.engine)).toEqual(["chatgpt"]);
    expect(web.summaries[0].answers).toBe(1);
    expect(web.run?.web).toMatchObject({ expected: 1, completed: 1 });
    expect(web.run?.[progressKey]).toMatchObject({
      expected: 1,
      completed: 1,
      verifiedExplanations: 1,
    });
    expect(web.run?.usage).toEqual([
      expect.objectContaining({
        provider: "openrouter",
        estimatedUsd: 0.025,
        confirmedUnits: 2,
        confirmedChargeUsd: 0.003,
        equivalentUsd: null,
      }),
    ]);
    const api = await loadAiResults({ ...input, engines: [engine] });
    expect(api.rows.map(({ id }) => id)).toEqual([observationId]);
    const answer = await loadAiAnswer({ projectId, observationId });
    expect(answer).toMatchObject({
      answerMarkdown: "Respuesta API",
      followup: {
        answerMarkdown: "Explicación literal",
        modelVerification: {
          status: "verified",
          originalModel: model,
          followupModel: model,
          originalProvider: provider,
          followupProvider: provider,
        },
      },
    });

    await exportAiData({ ...input, format: "json" }, "https://app.openseo.so");
    const [, body] = r2Put.mock.calls[0];
    const exported = z
      .object({
        coverage: z.object({ expected: z.number() }),
        answers: z.array(
          z.object({ observation: z.object({ engine: z.string() }) }),
        ),
      })
      .parse(JSON.parse(body));
    expect(exported.coverage.expected).toBe(1);
    expect(exported.answers).toHaveLength(2);
    expect(
      new Set(exported.answers.map(({ observation }) => observation.engine)),
    ).toEqual(new Set(["chatgpt", engine]));
    expect(body).toContain('"modelVerification"');
    expect(body).not.toContain("private-replay");

    await testDb.client.execute({
      sql: "UPDATE ai_followups SET model_verification = 'mismatch' WHERE observation_id = ?",
      args: [observationId],
    });
    const unverified = await loadAiAnswer({ projectId, observationId });
    expect(unverified.followup).toMatchObject({
      status: "unavailable",
      answerMarkdown: null,
      sources: [],
      modelVerification: { status: "mismatch" },
    });
  },
);
