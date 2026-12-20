import type { Client } from "@libsql/client";
import {
  AiVisibilityRepository as repo,
  type RunRow,
} from "../repositories/AiVisibilityRepository";
import { configuration } from "./aiVisibilityTestFixtures";

export const projectId = "project";
export const own = { name: "OpenSEO", domain: "openseo.so", own: true };
const rival = { name: "Ahrefs", domain: "ahrefs.com", own: false };
type Answer = {
  markdown?: string | null;
  /** The stored error of a failed answer. */
  failed?: string;
  mentioned?: string[];
  cited?: string[];
  sources?: string[];
};

/** One run of the given answers, each on its own prompt. */
export async function seedRun(
  trigger: RunRow["trigger"],
  answers: Answer[],
  createdAt = "2026-09-05T12:00:00.000Z",
) {
  const config =
    (await repo.getConfiguration(projectId)) ??
    configuration({ engines: ["chatgpt"], prompts: [] });
  const prompts = answers.map((_, index) => ({
    id: `prompt-${index}`,
    trackerId: config.tracker.id,
    topic: "General",
    text: `Question ${index}?`,
    paused: false,
    archived: false,
    createdAt,
  }));
  await repo.saveConfiguration({ ...config, prompts });
  const runId = `${trigger}-${createdAt}`;
  await repo.createRun(
    {
      id: runId,
      trackerId: config.tracker.id,
      projectId,
      trigger,
      status: "completed",
      locationCode: 2840,
      languageCode: "en",
      createdAt,
    },
    prompts.map((prompt) => ({
      id: `${runId}:${prompt.id}`,
      runId,
      promptId: prompt.id,
      engine: "chatgpt",
      branded: false,
    })),
  );
  for (const [index, answer] of answers.entries()) {
    const id = `${runId}:prompt-${index}`;
    await repo.persistAnswer({
      observationId: id,
      values: answer.failed
        ? { status: "failed", error: answer.failed }
        : { status: "completed", answerMarkdown: answer.markdown ?? null },
      sources: (answer.sources ?? []).map((url, position) => ({
        id: crypto.randomUUID(),
        observationId: id,
        url,
        domain: new URL(url).hostname,
        title: null,
        position: position + 1,
      })),
      matches: answer.failed
        ? []
        : [own, rival].map((brand) => {
            const mentioned = !!answer.mentioned?.includes(brand.name);
            return {
              id: crypto.randomUUID(),
              observationId: id,
              ...brand,
              mentioned,
              cited: !!answer.cited?.includes(brand.name),
              firstMention: mentioned
                ? (answer.markdown?.indexOf(brand.name) ?? null)
                : null,
            };
          }),
    });
  }
  return runId;
}

export async function seedFollowup(
  client: Client,
  observationId: string,
  markdown: string | null,
) {
  await client.execute({
    sql: "UPDATE ai_observations SET methodology = 'brightdata' WHERE id = ?",
    args: [observationId],
  });
  await client.execute({
    sql: `INSERT INTO ai_followups
          (observation_id, prompt, version, brand_name, brand_domain, price_micros, status, answer_markdown)
          VALUES (?, 'What would you say about OpenSEO?', 1, 'OpenSEO', 'openseo.so', 100, ?, ?)`,
    args: [observationId, markdown ? "completed" : "pending", markdown],
  });
}
