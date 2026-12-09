import { groupByProp } from "remeda";
import type {
  AiFollowup,
  AiObservationRow,
  AiRun,
  AiRunProviderUsage,
} from "@/shared/ai-visibility";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import {
  followupProviders,
  supportsFollowup,
} from "./aiVisibilityFollowupConfig";

export async function getConversationDetails(ids: string[]) {
  const { followups, sources } = await conversations.getDetails(ids);
  const byObservation = groupByProp(sources, "observationId");
  const result = new Map<string, AiFollowup>();
  for (const row of followups) {
    if (!row.methodology) continue;
    result.set(row.observationId, {
      status: row.status,
      provider: row.methodology,
      prompt: row.prompt,
      answerMarkdown: row.answerMarkdown,
      collectedAt: row.collectedAt,
      error: row.error,
      sources: (byObservation[row.observationId] ?? []).map(
        ({ url, domain, title, position }) => ({
          url,
          domain,
          title,
          position,
        }),
      ),
    });
  }
  return result;
}

export async function getRunConversationCosts(runId: string) {
  const captures = await conversations.listForRun(runId);
  if (!captures.length) return null;
  const byObservation = groupByProp(
    await conversations.listOperations(runId),
    "observationId",
  );
  const usage = new Map<
    string,
    Omit<
      AiRunProviderUsage,
      "estimatedUsd" | "equivalentUsd" | "confirmedChargeUsd"
    > & {
      estimatedMicros: number;
      equivalentMicros: number;
      chargeMicros: number | null;
      chargeIncomplete: boolean;
    }
  >();
  const followups: NonNullable<AiRun["followups"]> = {
    expected: captures.length,
    pending: 0,
    completed: 0,
    failed: 0,
    unavailable: 0,
    unconfirmed: 0,
  };
  for (const { row, engine, methodology: provider } of captures) {
    const status =
      row.status === "reconciliation_required" ? "unconfirmed" : row.status;
    followups[status]++;

    if (!provider || !supportsFollowup(engine)) continue;
    const { unit, units } = followupProviders[engine];
    const summary = usage.get(provider) ?? {
      provider,
      unit,
      estimatedUnits: 0,
      confirmedUnits: 0,
      unknownOperations: 0,
      estimatedMicros: 0,
      equivalentMicros: 0,
      chargeMicros: null,
      chargeIncomplete: false,
    };
    summary.estimatedUnits += units;
    summary.estimatedMicros += units * row.priceMicros;
    for (const operation of byObservation[row.observationId] ?? []) {
      if (operation.units === null) summary.unknownOperations++;
      else {
        summary.confirmedUnits += operation.units;
        summary.equivalentMicros += operation.units * row.priceMicros;
      }
      if (operation.chargeMicros === null && operation.units !== 0)
        summary.chargeIncomplete = true;
      if (operation.chargeMicros !== null)
        summary.chargeMicros =
          (summary.chargeMicros ?? 0) + operation.chargeMicros;
    }
    usage.set(provider, summary);
  }
  return {
    followups,
    usage: [...usage.values()].map(
      ({
        estimatedMicros,
        equivalentMicros,
        chargeMicros,
        chargeIncomplete,
        ...summary
      }) => ({
        ...summary,
        estimatedUsd: estimatedMicros / 1e6,
        equivalentUsd: equivalentMicros / 1e6,
        confirmedChargeUsd:
          chargeMicros === null || chargeIncomplete ? null : chargeMicros / 1e6,
      }),
    ),
  };
}

export async function runWithConversationCosts(run: AiRun | null) {
  if (!run) return null;
  const conversation = await getRunConversationCosts(run.id);
  return { ...run, ...conversation };
}

export async function addConversationProgress(
  run: AiRun | null,
  rows: AiObservationRow[],
) {
  const [followups, runWithCosts] = await Promise.all([
    conversations.listStatuses(rows.map(({ id }) => id)),
    runWithConversationCosts(run),
  ]);
  const statuses = new Map(
    followups.map(({ observationId, status }) => [observationId, status]),
  );
  return {
    run: runWithCosts,
    rows: rows.map((row) => {
      const followupStatus = statuses.get(row.id);
      return followupStatus ? { ...row, followupStatus } : row;
    }),
  };
}
