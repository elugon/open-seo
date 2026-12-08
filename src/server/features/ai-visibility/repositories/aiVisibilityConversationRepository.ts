import { and, asc, eq, exists, inArray, isNull, ne, sql } from "drizzle-orm";
import { chunk } from "remeda";
import { db } from "@/db";
import { runBatch } from "@/db/runBatch";
import {
  aiFollowups,
  aiFollowupSources,
  aiFollowupOperations,
  aiObservations,
} from "@/db/schema";
import type { AiSource } from "@/shared/ai-visibility";

type Operation = typeof aiFollowupOperations.$inferSelect;
type Followup = typeof aiFollowups.$inferSelect;

async function listStatuses(ids: string[]) {
  const statuses: Pick<Followup, "observationId" | "status">[] = [];
  for (const batch of chunk(ids, 80)) {
    statuses.push(
      ...(await db
        .select({
          observationId: aiFollowups.observationId,
          status: aiFollowups.status,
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
      },
      engine: aiObservations.engine,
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
  sources: AiSource[] = [],
  operation?: { step: number; patch: Partial<Operation> },
) {
  await runBatch((tx) => [
    ...(patch.status === "completed"
      ? [
          tx
            .delete(aiFollowupSources)
            .where(eq(aiFollowupSources.observationId, id)),
        ]
      : []),
    ...chunk(sources, 16).map((batch) =>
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
      .set({ continuationToken: null })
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
        .set({ continuationToken: null })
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
  updateOperation,
  saveFollowup,
  expireRun,
};
