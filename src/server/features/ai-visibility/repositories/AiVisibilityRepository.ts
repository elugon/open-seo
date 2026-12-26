import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
} from "drizzle-orm";
import { chunk } from "remeda";
import { db } from "@/db";
import { runBatch } from "@/db/runBatch";
import {
  aiTrackers,
  aiPrompts,
  aiRuns,
  aiObservations,
  aiFollowups,
  projects,
  projectCompetitors,
} from "@/db/schema";
import {
  getEvidence,
  getWebEvidence,
  getWebEvidencePage,
  persistAnswer,
} from "./aiVisibilityEvidenceRepository";
import {
  getTracker,
  getConfiguration,
  saveConfiguration,
  replaceResearchKeywords,
  type ObservationRow,
  type RunRow,
  type TrackerRow,
} from "./aiVisibilityConfigurationRepository";
export type {
  ConfigurationRows,
  RunRow,
  ObservationRow,
  PromptRow,
  TrackerRow,
} from "./aiVisibilityConfigurationRepository";

const ACTIVE_RUN_STATUSES: RunRow["status"][] = ["queued", "running"];

/** One atomic batch; the one-active-run index rejects a second active run. */
async function createRun(
  run: typeof aiRuns.$inferInsert,
  observations: (typeof aiObservations.$inferInsert)[],
  followups: (typeof aiFollowups.$inferInsert)[] = [],
) {
  await runBatch((tx) => [
    tx.insert(aiRuns).values(run),
    // A full tracker is 1,800 answers, too many for one statement each. D1
    // allows 100 bound parameters per statement. Unavailable pilot rows
    // also bind the provider, status and error.
    ...chunk(observations, 10).map((rows) =>
      tx.insert(aiObservations).values(rows),
    ),
    ...chunk(followups, 10).map((rows) => tx.insert(aiFollowups).values(rows)),
  ]);
}

async function getRun(projectId: string, runId: string) {
  return (
    (
      await db
        .select()
        .from(aiRuns)
        .where(and(eq(aiRuns.projectId, projectId), eq(aiRuns.id, runId)))
        .limit(1)
    )[0] ?? null
  );
}

async function getRunInternal(runId: string) {
  return (
    (await db.select().from(aiRuns).where(eq(aiRuns.id, runId)).limit(1))[0] ??
    null
  );
}

async function listRuns(projectId: string, limit = 20, before?: RunRow) {
  return db
    .select()
    .from(aiRuns)
    .where(
      and(
        eq(aiRuns.projectId, projectId),
        before
          ? or(
              lt(aiRuns.createdAt, before.createdAt),
              and(
                eq(aiRuns.createdAt, before.createdAt),
                lt(aiRuns.id, before.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(desc(aiRuns.createdAt), desc(aiRuns.id))
    .limit(limit);
}

async function getActiveRun(trackerId: string) {
  return (
    (
      await db
        .select()
        .from(aiRuns)
        .where(
          and(
            eq(aiRuns.trackerId, trackerId),
            inArray(aiRuns.status, ACTIVE_RUN_STATUSES),
          ),
        )
        .limit(1)
    )[0] ?? null
  );
}

const observationColumns = {
  id: aiObservations.id,
  runId: aiObservations.runId,
  promptId: aiObservations.promptId,
  engine: aiObservations.engine,
  branded: aiObservations.branded,
  methodology: aiObservations.methodology,
  status: aiObservations.status,
  collectedAt: aiObservations.collectedAt,
  answerMarkdown: aiObservations.answerMarkdown,
  processingVersion: aiObservations.processingVersion,
  searchResultsStatus: aiObservations.searchResultsStatus,
  fanOutQueriesStatus: aiObservations.fanOutQueriesStatus,
  error: aiObservations.error,
  prompt: aiPrompts.text,
  topic: aiPrompts.topic,
};
export type ObservationWithPrompt = ObservationRow & {
  prompt: string;
  topic: string;
};

/** Answers with their prompt's exact text and current topic. */
async function getObservations(
  runIds: string[],
  promptId?: string,
): Promise<ObservationWithPrompt[]> {
  if (!runIds.length) return [];
  return db
    .select(observationColumns)
    .from(aiObservations)
    .innerJoin(aiPrompts, eq(aiPrompts.id, aiObservations.promptId))
    .where(
      and(
        inArray(aiObservations.runId, runIds),
        promptId ? eq(aiObservations.promptId, promptId) : undefined,
      ),
    )
    .orderBy(
      asc(aiPrompts.topic),
      asc(aiPrompts.text),
      asc(aiObservations.engine),
      asc(aiObservations.id),
    );
}

async function getObservation(id: string) {
  return (
    (
      await db
        .select(observationColumns)
        .from(aiObservations)
        .innerJoin(aiPrompts, eq(aiPrompts.id, aiObservations.promptId))
        .where(eq(aiObservations.id, id))
        .limit(1)
    )[0] ?? null
  );
}

/**
 * Prompts with at least one collected answer, in any run. A completed
 * collection with no answer text (no AI Overview shown) does not count.
 */
async function listAnsweredPromptIds(trackerId: string) {
  const rows = await db
    .selectDistinct({ promptId: aiObservations.promptId })
    .from(aiObservations)
    .innerJoin(aiPrompts, eq(aiPrompts.id, aiObservations.promptId))
    .where(
      and(
        eq(aiPrompts.trackerId, trackerId),
        eq(aiObservations.status, "completed"),
        // SQL `<> ''` is also false for NULL, so this excludes both.
        ne(aiObservations.answerMarkdown, ""),
      ),
    );
  return rows.map((row) => row.promptId);
}

/** Fails the given answers, or every unfinished answer in the run. */
async function failPendingObservations(
  runId: string,
  error: string,
  ids?: string[],
) {
  await db
    .update(aiObservations)
    .set({ status: "failed", error })
    .where(
      and(
        eq(aiObservations.runId, runId),
        eq(aiObservations.status, "pending"),
        ids ? inArray(aiObservations.id, ids) : undefined,
      ),
    );
}

/** Advances a due tracker only if no one else has since, like claimDueConfig. */
async function claimDueTracker(input: {
  trackerId: string;
  observedNextCheckAt: string;
  values: Partial<TrackerRow>;
}) {
  const claimed = await db
    .update(aiTrackers)
    .set(input.values)
    .where(
      and(
        eq(aiTrackers.id, input.trackerId),
        eq(aiTrackers.enabled, true),
        eq(aiTrackers.nextCheckAt, input.observedNextCheckAt),
      ),
    )
    .returning({ id: aiTrackers.id });
  return claimed.length > 0;
}

export const AiVisibilityRepository = {
  listResearchKeywords: async (projectId: string) =>
    (
      (
        await db
          .select({ keywords: projects.aiResearchKeywords })
          .from(projects)
          .where(eq(projects.id, projectId))
      )[0]?.keywords ?? ""
    )
      .split("\n")
      .filter(Boolean),
  replaceResearchKeywords,
  getTracker,
  getConfiguration,
  saveConfiguration,
  updateTracker: (id: string, values: Partial<TrackerRow>) =>
    db.update(aiTrackers).set(values).where(eq(aiTrackers.id, id)),
  claimDueTracker,
  /** Oldest due first; every processed tracker advances its next check. */
  listDue: (now: string) =>
    db
      .select({ tracker: aiTrackers, organizationId: projects.organizationId })
      .from(aiTrackers)
      .innerJoin(projects, eq(projects.id, aiTrackers.projectId))
      .where(
        and(
          eq(aiTrackers.enabled, true),
          lte(aiTrackers.nextCheckAt, now),
          isNull(projects.archivedAt),
        ),
      )
      .orderBy(asc(aiTrackers.nextCheckAt))
      .limit(50),
  createRun,
  getRun,
  getRunInternal,
  listRuns,
  getActiveRun,
  getLatestScheduledRun: async (projectId: string) =>
    (
      await db
        .select()
        .from(aiRuns)
        .where(
          and(eq(aiRuns.projectId, projectId), ne(aiRuns.trigger, "manual")),
        )
        .orderBy(desc(aiRuns.createdAt), desc(aiRuns.id))
        .limit(1)
    )[0] ?? null,
  updateRun: (id: string, values: Partial<RunRow>) =>
    db.update(aiRuns).set(values).where(eq(aiRuns.id, id)),
  /**
   * Updates a run only while it is queued or running, and reports whether it
   * did, so a failed run can't be restarted by a workflow that read it first.
   */
  updateActiveRun: async (id: string, values: Partial<RunRow>) =>
    (
      await db
        .update(aiRuns)
        .set(values)
        .where(
          and(eq(aiRuns.id, id), inArray(aiRuns.status, ACTIVE_RUN_STATUSES)),
        )
        .returning({ id: aiRuns.id })
    ).length > 0,
  getObservations,
  getObservation,
  listAnsweredPromptIds,
  listCompletedFollowups: (runIds: string[]) =>
    runIds.length
      ? db
          .select({
            runId: aiObservations.runId,
            engine: aiObservations.engine,
            methodology: aiObservations.methodology,
            modelVerification: aiFollowups.modelVerification,
          })
          .from(aiObservations)
          .innerJoin(
            aiFollowups,
            eq(aiFollowups.observationId, aiObservations.id),
          )
          .where(
            and(
              inArray(aiObservations.runId, runIds),
              eq(aiFollowups.status, "completed"),
            ),
          )
          .groupBy(
            aiObservations.runId,
            aiObservations.engine,
            aiObservations.methodology,
            aiFollowups.modelVerification,
          )
      : Promise.resolve([]),
  getObservationStatuses: (runIds: string[]) =>
    runIds.length
      ? db
          .select({
            runId: aiObservations.runId,
            status: aiObservations.status,
            error: aiObservations.error,
            engine: aiObservations.engine,
          })
          .from(aiObservations)
          .where(inArray(aiObservations.runId, runIds))
      : Promise.resolve([]),
  listPendingObservationIds: async (runId: string) =>
    (
      await db
        .select({ id: aiObservations.id })
        .from(aiObservations)
        .where(
          and(
            eq(aiObservations.runId, runId),
            eq(aiObservations.status, "pending"),
          ),
        )
    ).map((row) => row.id),
  listFailedObservationIds: async (runId: string, error: string) =>
    (
      await db
        .select({ id: aiObservations.id })
        .from(aiObservations)
        .where(
          and(
            eq(aiObservations.runId, runId),
            eq(aiObservations.status, "failed"),
            eq(aiObservations.error, error),
          ),
        )
    ).map((row) => row.id),
  getEvidence,
  getWebEvidence,
  getWebEvidencePage,
  persistAnswer,
  failPendingObservations,
  getProject: async (projectId: string) =>
    (
      await db
        .select()
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1)
    )[0] ?? null,
  listCompetitors: (projectId: string) =>
    db
      .select()
      .from(projectCompetitors)
      .where(eq(projectCompetitors.projectId, projectId)),
};
