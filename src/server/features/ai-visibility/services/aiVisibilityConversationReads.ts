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

function publicFollowupStatus(
  status: AiFollowup["status"],
  isGeminiApi: boolean,
  verification: string | null,
): AiFollowup["status"] {
  return isGeminiApi && status === "completed" && verification !== "verified"
    ? "unavailable"
    : status;
}

export async function getConversationDetails(ids: string[]) {
  const { followups, sources } = await conversations.getDetails(ids);
  const byObservation = groupByProp(sources, "observationId");
  const result = new Map<string, AiFollowup>();
  for (const row of followups) {
    if (!row.methodology) continue;
    const status = publicFollowupStatus(
      row.status,
      row.methodology === "openrouter",
      row.modelVerification,
    );
    const publish = row.methodology !== "openrouter" || status === "completed";
    result.set(row.observationId, {
      status,
      provider: row.methodology,
      prompt: row.prompt,
      answerMarkdown: publish ? row.answerMarkdown : null,
      collectedAt: publish ? row.collectedAt : null,
      error: row.error,
      ...((row.modelVerification ||
        (row.methodology === "openrouter" &&
          (row.originalModel || row.originalProvider))) && {
        modelVerification: {
          status: row.modelVerification ?? "missing",
          originalModel: row.originalModel,
          originalProvider: row.originalProvider,
          followupModel: row.followupModel,
          followupProvider: row.followupProvider,
        },
      }),
      sources: (publish ? (byObservation[row.observationId] ?? []) : []).map(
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
  const geminiApi = {
    expected: 0,
    completed: 0,
    failed: 0,
    pending: 0,
    verifiedExplanations: 0,
  };
  for (const {
    row,
    engine,
    methodology: provider,
    observationStatus,
  } of captures) {
    const visibleStatus = publicFollowupStatus(
      row.status,
      engine === "gemini_api",
      row.modelVerification,
    );
    const status =
      visibleStatus === "reconciliation_required"
        ? "unconfirmed"
        : visibleStatus;
    followups[status]++;

    if (engine === "gemini_api") {
      geminiApi.expected++;
      geminiApi[observationStatus]++;
      if (row.status === "completed" && row.modelVerification === "verified")
        geminiApi.verifiedExplanations++;
    }
    if (!provider) continue;
    const isOpenRouter = provider === "openrouter";
    const operations = byObservation[row.observationId] ?? [];
    if (isOpenRouter && row.priceMicros === 0 && !operations.length) continue;
    const terms = supportsFollowup(engine) ? followupProviders[engine] : null;
    if (!terms && !isOpenRouter) continue;
    const { unit, units } = terms ?? { unit: "requests", units: 2 };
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
    if (row.priceMicros > 0 || !isOpenRouter) {
      summary.estimatedUnits += units;
      summary.estimatedMicros += (isOpenRouter ? 1 : units) * row.priceMicros;
    }
    for (const operation of operations) {
      if (operation.units === null) summary.unknownOperations++;
      else {
        summary.confirmedUnits += operation.units;
        if (!isOpenRouter)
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
    ...(geminiApi.expected > 0 && { geminiApi }),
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
        equivalentUsd:
          summary.provider === "openrouter" ? null : equivalentMicros / 1e6,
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
  const statuses = new Map(followups.map((row) => [row.observationId, row]));
  return {
    run: runWithCosts,
    rows: rows.map((row) => {
      const followup = statuses.get(row.id);
      if (!followup) return row;
      return {
        ...row,
        followupStatus: publicFollowupStatus(
          followup.status,
          row.engine === "gemini_api",
          followup.modelVerification,
        ),
      };
    }),
  };
}
