import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  notExists,
  sql,
} from "drizzle-orm";
import { chunk } from "remeda";
import { db } from "@/db";
import { runBatch } from "@/db/runBatch";
import {
  aiFollowups,
  aiFollowupSources,
  aiFollowupOperations,
  aiObservations,
  aiRuns,
  aiTrackers,
} from "@/db/schema";
import type { AiSource } from "@/shared/ai-visibility";

type Operation = typeof aiFollowupOperations.$inferSelect;
type Followup = typeof aiFollowups.$inferSelect;

async function listStatuses(ids: string[]) {
  const statuses: Pick<
    Followup,
    "observationId" | "status" | "modelVerification"
  >[] = [];
  for (const batch of chunk(ids, 80)) {
    statuses.push(
      ...(await db
        .select({
          observationId: aiFollowups.observationId,
          status: aiFollowups.status,
          modelVerification: aiFollowups.modelVerification,
        })
        .from(aiFollowups)
        .where(inArray(aiFollowups.observationId, batch))),
    );
  }
  return statuses;
}

async function getDetails(ids: string[]) {
  const followups: (Followup & {
    methodology: (typeof aiObservations.$inferSelect)["methodology"];
  })[] = [];
  const sources: (typeof aiFollowupSources.$inferSelect)[] = [];
  for (const batch of chunk(ids, 80)) {
    const [rows, citations] = await Promise.all([
      db
        .select({ row: aiFollowups, methodology: aiObservations.methodology })
        .from(aiFollowups)
        .innerJoin(
          aiObservations,
          eq(aiObservations.id, aiFollowups.observationId),
        )
        .where(inArray(aiFollowups.observationId, batch)),
      db
        .select()
        .from(aiFollowupSources)
        .where(inArray(aiFollowupSources.observationId, batch))
        .orderBy(asc(aiFollowupSources.position)),
    ]);
    followups.push(
      ...rows.map(({ row, methodology }) => ({ ...row, methodology })),
    );
    sources.push(...citations);
  }
  return { followups, sources };
}

async function listForRun(runId: string) {
  return db
    .select({
      row: {
        observationId: aiFollowups.observationId,
        status: aiFollowups.status,
        priceMicros: aiFollowups.priceMicros,
        modelVerification: aiFollowups.modelVerification,
      },
      engine: aiObservations.engine,
      observationStatus: aiObservations.status,
      methodology: aiObservations.methodology,
    })
    .from(aiFollowups)
    .innerJoin(aiObservations, eq(aiObservations.id, aiFollowups.observationId))
    .where(eq(aiObservations.runId, runId));
}

async function getFollowup(observationId: string) {
  return (
    (
      await db
        .select()
        .from(aiFollowups)
        .where(eq(aiFollowups.observationId, observationId))
        .limit(1)
    )[0] ?? null
  );
}

async function getOperation(observationId: string, step: number) {
  return (
    (
      await db
        .select()
        .from(aiFollowupOperations)
        .where(
          and(
            eq(aiFollowupOperations.observationId, observationId),
            eq(aiFollowupOperations.step, step),
          ),
        )
        .limit(1)
    )[0] ?? null
  );
}

async function listOperations(runId: string) {
  return db
    .select({
      observationId: aiFollowupOperations.observationId,
      units: aiFollowupOperations.units,
      chargeMicros: aiFollowupOperations.chargeMicros,
    })
    .from(aiFollowupOperations)
    .innerJoin(
      aiObservations,
      eq(aiObservations.id, aiFollowupOperations.observationId),
    )
    .where(eq(aiObservations.runId, runId));
}

async function claimOperation(observationId: string, step: number) {
  const rows = await db
    .insert(aiFollowupOperations)
    .values({ observationId, step, startedAt: new Date().toISOString() })
    .onConflictDoNothing()
    .returning({ observationId: aiFollowupOperations.observationId });
  return rows.length === 1;
}

function overdrawnGeminiPairs(runId: string) {
  return db
    .select({ id: aiFollowups.observationId })
    .from(aiFollowupOperations)
    .innerJoin(
      aiFollowups,
      eq(aiFollowups.observationId, aiFollowupOperations.observationId),
    )
    .innerJoin(aiObservations, eq(aiObservations.id, aiFollowups.observationId))
    .where(
      and(
        eq(aiObservations.runId, runId),
        eq(aiObservations.engine, "gemini_api"),
      ),
    )
    .groupBy(aiFollowups.observationId, aiFollowups.priceMicros)
    .having(
      sql`sum(${aiFollowupOperations.chargeMicros}) > ${aiFollowups.priceMicros}`,
    );
}

async function isGeminiBudgetOverdrawn(runId: string) {
  const [overdrawn] = await overdrawnGeminiPairs(runId).limit(1);
  return !!overdrawn;
}

/** Checks revocation and the run's fixed pair reservations when claiming. */
async function claimGeminiOperation(
  runId: string,
  observationId: string,
  step: number,
) {
  const eligible = db
    .select({
      observationId: aiFollowups.observationId,
      step: sql<number>`${step}`.as("step"),
      receipt: sql<string | null>`null`.as("receipt"),
      continuationToken: sql<string | null>`null`.as("continuation_token"),
      contextJson: sql<string | null>`null`.as("context_json"),
      startedAt: sql<string>`${new Date().toISOString()}`.as("started_at"),
      finalizedAt: sql<string | null>`null`.as("finalized_at"),
      units: sql<number | null>`null`.as("units"),
      chargeMicros: sql<number | null>`null`.as("charge_micros"),
    })
    .from(aiFollowups)
    .innerJoin(aiObservations, eq(aiObservations.id, aiFollowups.observationId))
    .innerJoin(aiRuns, eq(aiRuns.id, aiObservations.runId))
    .innerJoin(aiTrackers, eq(aiTrackers.id, aiRuns.trackerId))
    .where(
      and(
        eq(aiFollowups.observationId, observationId),
        eq(aiFollowups.status, "pending"),
        eq(aiObservations.methodology, "openrouter"),
        eq(aiObservations.engine, "gemini_api"),
        eq(aiObservations.status, step === 1 ? "pending" : "completed"),
        eq(aiRuns.id, runId),
        eq(aiRuns.status, "running"),
        eq(aiTrackers.geminiApiEnabled, true),
        notExists(overdrawnGeminiPairs(runId)),
      ),
    );
  const [claimed] = await db
    .insert(aiFollowupOperations)
    .select(eligible)
    .onConflictDoNothing()
    .returning({ observationId: aiFollowupOperations.observationId });
  return !!claimed;
}

async function updateOperation(
  observationId: string,
  step: number,
  patch: Partial<Operation>,
) {
  await db
    .update(aiFollowupOperations)
    .set(patch)
    .where(
      and(
        eq(aiFollowupOperations.observationId, observationId),
        eq(aiFollowupOperations.step, step),
        isNull(aiFollowupOperations.finalizedAt),
      ),
    );
}

async function saveFollowup(
  id: string,
  patch: Partial<Followup>,
  sources?: AiSource[],
  operation?: { step: number; patch: Partial<Operation> },
  originalFailure?: string,
) {
  await runBatch((tx) => [
    ...(originalFailure
      ? [
          tx
            .update(aiObservations)
            .set({ status: "failed", error: originalFailure })
            .where(
              and(
                eq(aiObservations.id, id),
                eq(aiObservations.status, "pending"),
              ),
            ),
        ]
      : []),
    ...(sources
      ? [
          tx
            .delete(aiFollowupSources)
            .where(eq(aiFollowupSources.observationId, id)),
        ]
      : []),
    ...chunk(sources ?? [], 16).map((batch) =>
      tx.insert(aiFollowupSources).values(
        batch.map((source) => ({
          ...source,
          id: crypto.randomUUID(),
          observationId: id,
        })),
      ),
    ),
    tx
      .update(aiFollowups)
      .set(patch)
      .where(
        and(
          eq(aiFollowups.observationId, id),
          ne(aiFollowups.status, "completed"),
        ),
      ),
    ...(operation
      ? [
          tx
            .update(aiFollowupOperations)
            .set(operation.patch)
            .where(
              and(
                eq(aiFollowupOperations.observationId, id),
                eq(aiFollowupOperations.step, operation.step),
                isNull(aiFollowupOperations.finalizedAt),
              ),
            ),
        ]
      : []),
    tx
      .update(aiFollowupOperations)
      .set({ continuationToken: null, contextJson: null })
      .where(
        and(
          eq(aiFollowupOperations.observationId, id),
          eq(aiFollowupOperations.step, 1),
        ),
      ),
  ]);
}

async function expireRun(runId: string) {
  await runBatch((tx) => {
    const ids = tx
      .select({ id: aiObservations.id })
      .from(aiObservations)
      .where(eq(aiObservations.runId, runId));
    const unresolved = exists(
      tx
        .select({ step: aiFollowupOperations.step })
        .from(aiFollowupOperations)
        .where(
          and(
            eq(aiFollowupOperations.observationId, aiFollowups.observationId),
            isNull(aiFollowupOperations.finalizedAt),
          ),
        ),
    );
    return [
      tx
        .update(aiObservations)
        .set({ status: "failed", error: "UPSTREAM_UNAVAILABLE" })
        .where(
          and(
            eq(aiObservations.runId, runId),
            eq(aiObservations.engine, "gemini_api"),
            eq(aiObservations.status, "pending"),
          ),
        ),
      tx
        .update(aiFollowups)
        .set({
          status: sql`case when ${unresolved} then 'reconciliation_required' else 'unavailable' end`,
          error: sql`case when ${unresolved} then 'The provider did not confirm delivery. Usage is unknown.' else 'The conversation ended before the explanation was collected.' end`,
        })
        .where(
          and(
            inArray(aiFollowups.observationId, ids),
            eq(aiFollowups.status, "pending"),
          ),
        ),
      tx
        .update(aiFollowupOperations)
        .set({ continuationToken: null, contextJson: null })
        .where(inArray(aiFollowupOperations.observationId, ids)),
    ];
  });
}

export const AiVisibilityConversationRepository = {
  listStatuses,
  getDetails,
  listForRun,
  getFollowup,
  getOperation,
  listOperations,
  claimOperation,
  claimGeminiOperation,
  isGeminiBudgetOverdrawn,
  updateOperation,
  saveFollowup,
  expireRun,
};
