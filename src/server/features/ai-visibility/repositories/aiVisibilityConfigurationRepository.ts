import { pickBy } from "remeda";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { runBatch } from "@/db/runBatch";
import { normalizeAiSuggestion } from "@/shared/ai-prompt-suggestions";
import { aiTrackers, aiPrompts, projects } from "@/db/schema";
import type { aiRuns, aiObservations } from "@/db/schema";

export type TrackerRow = typeof aiTrackers.$inferSelect;
export type PromptRow = typeof aiPrompts.$inferSelect;
export type RunRow = typeof aiRuns.$inferSelect;
export type ObservationRow = typeof aiObservations.$inferSelect;
type Tx = Parameters<Parameters<typeof runBatch>[0]>[0];
export interface ConfigurationRows {
  tracker: TrackerRow;
  prompts: PromptRow[];
}

export async function getTracker(projectId: string) {
  return (
    (
      await db
        .select()
        .from(aiTrackers)
        .where(eq(aiTrackers.projectId, projectId))
        .limit(1)
    )[0] ?? null
  );
}

export async function getConfiguration(
  projectId: string,
): Promise<ConfigurationRows | null> {
  const tracker = await getTracker(projectId);
  if (!tracker) return null;
  const prompts = await db
    .select()
    .from(aiPrompts)
    .where(eq(aiPrompts.trackerId, tracker.id))
    .orderBy(asc(aiPrompts.createdAt), asc(aiPrompts.id));
  return { tracker, prompts };
}

function collectionSettings(tracker: TrackerRow) {
  return {
    followupsEnabled: tracker.followupsEnabled,
    followupsMaxCostMicros: tracker.followupsMaxCostMicros,
    geminiApiEnabled: tracker.geminiApiEnabled,
    geminiApiMaxCostMicros: tracker.geminiApiMaxCostMicros,
    openaiApiEnabled: tracker.openaiApiEnabled,
    openaiApiMaxCostMicros: tracker.openaiApiMaxCostMicros,
    chatgpt: tracker.chatgpt,
    gemini: tracker.gemini,
    googleAiOverview: tracker.googleAiOverview,
    googleAiMode: tracker.googleAiMode,
    claude: tracker.claude,
    perplexity: tracker.perplexity,
    locationCode: tracker.locationCode,
    languageCode: tracker.languageCode,
  };
}

export function sameCollectionConfiguration(
  first: ConfigurationRows | null,
  second: ConfigurationRows | null,
) {
  if (!first || !second) return first === second;
  return (
    first.tracker.id === second.tracker.id &&
    JSON.stringify(collectionSettings(first.tracker)) ===
      JSON.stringify(collectionSettings(second.tracker)) &&
    JSON.stringify(first.prompts) === JSON.stringify(second.prompts)
  );
}

export async function saveConfiguration(
  rows: ConfigurationRows,
  previous?: ConfigurationRows | null,
) {
  await runBatch((tx) => writeConfiguration(tx, rows, previous));
}

/** Upserts the tracker and its prompts. Applies only the patch when given its baseline. */
export function writeConfiguration(
  tx: Tx,
  rows: ConfigurationRows,
  previous?: ConfigurationRows | null,
) {
  const { tracker } = rows;
  const settings = collectionSettings(tracker);
  const originalSettings = previous && collectionSettings(previous.tracker);
  // A provider quote can outlive another request's changes. Only write the
  // columns changed by this patch, so unrelated authorizations stay revoked.
  const changedSettings = originalSettings
    ? pickBy(settings, (value, key) => value !== originalSettings[key])
    : settings;
  const trackerInsert = tx.insert(aiTrackers).values(tracker);
  const previousPrompts = new Map(
    previous?.prompts.map((prompt) => [prompt.id, prompt]),
  );
  return [
    Object.keys(changedSettings).length
      ? trackerInsert.onConflictDoUpdate({
          target: aiTrackers.id,
          set: changedSettings,
        })
      : trackerInsert.onConflictDoNothing({ target: aiTrackers.id }),
    ...rows.prompts.flatMap((prompt) => {
      const editable = {
        topic: prompt.topic,
        paused: prompt.paused,
        archived: prompt.archived,
      };
      const prior = previousPrompts.get(prompt.id);
      const changed = prior
        ? pickBy(editable, (value, key) => value !== prior[key])
        : editable;
      return Object.keys(changed).length
        ? [
            tx.insert(aiPrompts).values(prompt).onConflictDoUpdate({
              target: aiPrompts.id,
              set: changed,
            }),
          ]
        : [];
    }),
  ];
}

/** One keyword per line, so a keyword itself never holds a line break. */
function researchKeywordsText(names: string[]) {
  const keywords = [
    ...new Map(
      names.map((name) => [
        normalizeAiSuggestion(name),
        name.replace(/\s+/g, " ").trim(),
      ]),
    ).values(),
  ].filter(Boolean);
  return keywords.join("\n") || null;
}

/** Fills a project's missing Prompt Research keywords, in the given order. */
export function writeResearchKeywords(
  tx: Tx,
  projectId: string,
  names: string[],
) {
  return [
    tx
      .update(projects)
      .set({ aiResearchKeywords: researchKeywordsText(names) })
      .where(
        and(eq(projects.id, projectId), isNull(projects.aiResearchKeywords)),
      ),
  ];
}

/** Replaces a project's Prompt Research keywords with the given list. */
export async function replaceResearchKeywords(
  projectId: string,
  names: string[],
) {
  await db
    .update(projects)
    .set({ aiResearchKeywords: researchKeywordsText(names) })
    .where(eq(projects.id, projectId));
}
