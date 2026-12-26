import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";
import { structured, type McpCallResult } from "./mcp-isolation/mcp";

// Only test-defined values and UUID-validated IDs enter the local SQL.
export function seed(statements: string[]) {
  const persistDir = process.env.OPENSEO_TEST_PERSIST_DIR;
  if (!persistDir) throw new Error("Missing isolated D1 directory");
  execFileSync("wrangler", [
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    persistDir,
    "--command",
    statements.join(";"),
  ]);
}

export async function verifyEvidenceBatch(
  projectId: string,
  web: string[],
  question: string,
  ownerCall: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<McpCallResult>,
  page: Page,
) {
  const tracker = randomUUID();
  const runId = randomUUID();
  const oldest = Date.now() - 12 * 86_400_000;
  const now = new Date(oldest).toISOString();
  const api = ["gemini_api", "openai_api"];
  const statements = [
    `INSERT INTO ai_trackers (id, project_id, created_at) VALUES ('${tracker}', '${projectId}', '${now}')`,
    `INSERT INTO ai_runs (id, tracker_id, project_id, trigger, status, location_code, language_code, created_at, completed_at)
     VALUES ('${runId}', '${tracker}', '${projectId}', 'manual', 'completed', 2724, 'es', '${now}', '${now}')`,
  ];
  const expected = new Set<string>();
  for (let i = 1; i <= 25; i++) {
    const promptId = randomUUID();
    statements.push(`INSERT INTO ai_prompts (id, tracker_id, topic, text, created_at)
      VALUES ('${promptId}', '${tracker}', 'Fitness', '¿Ejercicio ${i}?', '${now}')`);
    for (const engine of [...web, ...api]) {
      const id = randomUUID();
      const key = `${engine}:${promptId}`;
      expected.add(key);
      statements.push(`INSERT INTO ai_observations (id, run_id, prompt_id, engine, methodology, branded, status, collected_at, answer_markdown)
        VALUES ('${id}', '${runId}', '${promptId}', '${engine}', ${api.includes(engine) ? "'openrouter'" : "NULL"}, ${i % 2}, 'completed', '${now}', 'Respuesta ${key}')`);
      if (api.includes(engine))
        statements.push(`INSERT INTO ai_followups (observation_id, prompt, version, brand_name, brand_domain, price_micros, status, answer_markdown, original_model, original_model_provider, followup_model, followup_model_provider, model_verification)
          VALUES ('${id}', '${question}', 1, 'Owner', 'example.com', 50000, 'completed', 'Explicación ${key}', '${engine}', 'Provider', '${engine}', 'Provider', 'verified')`);
    }
  }
  for (let day = 1; day <= 11; day++) {
    const webRun = randomUUID();
    const at = new Date(oldest + day * 86_400_000).toISOString();
    statements.push(
      `INSERT INTO ai_runs (id, tracker_id, project_id, trigger, status, location_code, language_code, created_at, completed_at)
       VALUES ('${webRun}', '${tracker}', '${projectId}', 'scheduled', 'completed', 2724, 'es', '${at}', '${at}')`,
      `INSERT INTO ai_observations (id, run_id, prompt_id, engine, branded, status, collected_at, answer_markdown)
       SELECT '${randomUUID()}', '${webRun}', id, 'chatgpt', 0, 'completed', '${at}', 'Web only'
       FROM ai_prompts WHERE tracker_id='${tracker}' AND text='¿Ejercicio 1?'`,
    );
  }
  seed(statements);
  const tool = "get_ai_visibility_results";
  const schema = z.object({
    data: z.object({
      nextCursor: z.string().nullable(),
      deferredAnswerIds: z.array(z.string()),
      answers: z.array(
        z.object({
          observation: z.object({ engine: z.string(), promptId: z.uuid() }),
          answerMarkdown: z.string(),
          followup: z
            .object({ prompt: z.string(), answerMarkdown: z.string() })
            .nullish(),
        }),
      ),
    }),
  });
  for (const selected of [web, api]) {
    let cursor: string | null = null;
    do {
      const result = await ownerCall(tool, {
        projectId,
        runId,
        engines: selected,
        branded: "all",
        includeAnswers: true,
        cursor,
      });
      const { data } = structured(result, schema, tool);
      expect(data.deferredAnswerIds).toEqual([]);
      expect(data.answers.length).toBeGreaterThan(0);
      for (const answer of data.answers) {
        const { engine, promptId } = answer.observation;
        const key = `${engine}:${promptId}`;
        expect(selected).toContain(engine);
        expect(expected.delete(key)).toBe(true);
        expect(answer.answerMarkdown).toBe(`Respuesta ${key}`);
        if (api.includes(engine))
          expect(answer.followup).toEqual({
            prompt: question,
            answerMarkdown: `Explicación ${key}`,
          });
      }
      cursor = data.nextCursor;
    } while (cursor);
  }
  expect(expected.size).toBe(0);
  await page.goto(`/p/${projectId}/ai-visibility?tab=explanations`);
  const history = page.getByRole("region", { name: "Explanation history" });
  await history.getByRole("button", { name: "Load older runs" }).click();
  await expect(
    history.getByRole("link", { name: /AI explanation.*OpenAI API/ }),
  ).toHaveCount(25);
  await expect(
    history.getByRole("link", { name: /AI explanation.*Gemini API/ }),
  ).toHaveCount(25);
  const archived = history.getByRole("link", {
    name: /AI explanation.*OpenAI API.*¿Ejercicio 1\?/,
  });
  await archived.click();
  await expect(page.getByText(/^Explicación openai_api:/)).toBeVisible();
  expect(new URL(page.url()).searchParams.get("runId")).toBe(runId);
  await page.getByRole("link", { name: "All explanations" }).click();
  await expect(archived).toBeVisible();
}
