import {
  and,
  asc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
} from "drizzle-orm";
import { chunk } from "remeda";
import { db } from "@/db";
import { runBatch } from "@/db/runBatch";
import {
  aiObservations,
  aiSources,
  aiWebEvidence,
  aiMatches,
  aiFollowups,
  aiFollowupOperations,
} from "@/db/schema";
import type { AiWebEvidenceKind } from "@/shared/ai-visibility";
import type { ParsedAiAnswer } from "../providers/dataforseoEvidence";
import type { ObservationRow } from "./aiVisibilityConfigurationRepository";

export async function getEvidence(observationIds: string[]) {
  const sources: (typeof aiSources.$inferSelect)[] = [];
  const matches: (typeof aiMatches.$inferSelect & {
    processingVersion: number | null;
  })[] = [];
  // Keep every IN list under D1's bind limit; result sets remain bounded by run size.
  for (let offset = 0; offset < observationIds.length; offset += 80) {
    const ids = observationIds.slice(offset, offset + 80);
    const [s, m] = await Promise.all([
      db
        .select()
        .from(aiSources)
        .where(inArray(aiSources.observationId, ids))
        .orderBy(asc(aiSources.position)),
      db
        .select({
          ...getTableColumns(aiMatches),
          processingVersion: aiObservations.processingVersion,
        })
        .from(aiMatches)
        .innerJoin(
          aiObservations,
          eq(aiMatches.observationId, aiObservations.id),
        )
        .where(inArray(aiMatches.observationId, ids)),
    ]);
    sources.push(...s);
    matches.push(...m);
  }
  return { sources, matches };
}

export async function getWebEvidence(observationIds: string[]) {
  const rows: (typeof aiWebEvidence.$inferSelect)[] = [];
  for (const ids of chunk(observationIds, 80)) {
    rows.push(
      ...(await db
        .select()
        .from(aiWebEvidence)
        .where(inArray(aiWebEvidence.observationId, ids))
        .orderBy(asc(aiWebEvidence.position))),
    );
  }
  return rows;
}

export function getWebEvidencePage(
  observationId: string,
  kind: AiWebEvidenceKind,
  after: number,
  limit: number,
) {
  return db
    .select({
      position: aiWebEvidence.position,
      value: aiWebEvidence.value,
      title: aiWebEvidence.title,
    })
    .from(aiWebEvidence)
    .where(
      and(
        eq(aiWebEvidence.observationId, observationId),
        eq(aiWebEvidence.kind, kind),
        gt(aiWebEvidence.position, after),
      ),
    )
    .orderBy(asc(aiWebEvidence.position))
    .limit(limit);
}

/** Replaces an answer's evidence, so a retried collect step stays idempotent. */
export async function persistAnswer(input: {
  observationId: string;
  values: Partial<ObservationRow>;
  webEvidence?: ParsedAiAnswer["webEvidence"];
  sources: (typeof aiSources.$inferInsert)[];
  matches: (typeof aiMatches.$inferInsert)[];
  firstConversationTurn?: {
    operation: Pick<
      typeof aiFollowupOperations.$inferSelect,
      "finalizedAt" | "receipt" | "units" | "chargeMicros" | "contextJson"
    > &
      Partial<
        Pick<
          typeof aiFollowupOperations.$inferSelect,
          "chargeUsdExact" | "nativeSearchUsed" | "observedSearchCountry"
        >
      >;
    model: string | null;
    provider: string | null;
  };
}) {
  const turn = input.firstConversationTurn;
  const webEvidence = input.webEvidence;
  const webRows = webEvidence
    ? (["search_results", "fan_out_queries"] as const).flatMap((kind) =>
        (webEvidence[kind] ?? []).map((item) => ({
          observationId: input.observationId,
          kind,
          ...item,
        })),
      )
    : [];
  await runBatch((tx) => [
    tx
      .delete(aiSources)
      .where(eq(aiSources.observationId, input.observationId)),
    tx
      .delete(aiMatches)
      .where(eq(aiMatches.observationId, input.observationId)),
    // Multi-row inserts keep the transaction to a few round trips, so a
    // collect step saving many answers does not hold pooled connections. D1
    // allows 100 bound parameters per statement: 6 columns per source and 8
    // per match.
    ...chunk(input.sources, 16).map((rows) =>
      tx.insert(aiSources).values(rows),
    ),
    ...chunk(input.matches, 12).map((rows) =>
      tx.insert(aiMatches).values(rows),
    ),
    ...(webEvidence
      ? [
          tx
            .delete(aiWebEvidence)
            .where(
              and(
                eq(aiWebEvidence.observationId, input.observationId),
                inArray(aiWebEvidence.kind, [
                  "search_results",
                  "fan_out_queries",
                ]),
              ),
            ),
          ...chunk(webRows, 20).map((rows) =>
            tx.insert(aiWebEvidence).values(rows),
          ),
        ]
      : []),
    tx
      .update(aiObservations)
      .set({
        ...input.values,
        ...(webEvidence && {
          searchResultsStatus:
            webEvidence.search_results === null ? "absent" : "provided",
          fanOutQueriesStatus:
            webEvidence.fan_out_queries === null ? "absent" : "provided",
        }),
      })
      .where(eq(aiObservations.id, input.observationId)),
    ...(turn
      ? [
          tx
            .update(aiFollowupOperations)
            .set(turn.operation)
            .where(
              and(
                eq(aiFollowupOperations.observationId, input.observationId),
                eq(aiFollowupOperations.step, 1),
                isNull(aiFollowupOperations.finalizedAt),
              ),
            ),
          tx
            .update(aiFollowups)
            .set({
              originalModel: turn.model,
              originalProvider: turn.provider,
            })
            .where(eq(aiFollowups.observationId, input.observationId)),
        ]
      : []),
  ]);
}
