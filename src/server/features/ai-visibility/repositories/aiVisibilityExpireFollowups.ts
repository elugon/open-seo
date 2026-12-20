import { and, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { runBatch } from "@/db/runBatch";
import { aiFollowupOperations, aiFollowups, aiObservations } from "@/db/schema";

export async function expireFollowups(scope: "run" | "legacy", id: string) {
  await runBatch((tx) => {
    const pending = eq(aiFollowups.status, "pending");
    const ids = tx
      .select({ id: aiObservations.id })
      .from(aiObservations)
      .where(
        eq(scope === "run" ? aiObservations.runId : aiObservations.id, id),
      );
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
    const closeFollowups = tx
      .update(aiFollowups)
      .set({
        status: sql`case when ${unresolved} then 'reconciliation_required' else 'unavailable' end`,
        error: sql`case when ${unresolved} then 'The provider did not confirm delivery. Usage is unknown.' else 'The conversation ended before the explanation was collected.' end`,
      })
      .where(and(inArray(aiFollowups.observationId, ids), pending));
    const pendingIds = tx
      .select({ id: aiFollowups.observationId })
      .from(aiFollowups)
      .where(and(inArray(aiFollowups.observationId, ids), pending));
    const clearIds = scope === "run" ? ids : pendingIds;
    const clearContinuations = tx
      .update(aiFollowupOperations)
      .set({ continuationToken: null, contextJson: null })
      .where(inArray(aiFollowupOperations.observationId, clearIds));

    // The scoped selection requires a pending follow-up, so clear its private
    // continuation before changing its status in the same transaction.
    if (scope === "legacy") return [clearContinuations, closeFollowups];
    return [
      tx
        .update(aiObservations)
        .set({ status: "failed", error: "UPSTREAM_UNAVAILABLE" })
        .where(
          and(
            eq(aiObservations.runId, id),
            inArray(aiObservations.engine, ["gemini_api", "openai_api"]),
            eq(aiObservations.status, "pending"),
          ),
        ),
      closeFollowups,
      clearContinuations,
    ];
  });
}
