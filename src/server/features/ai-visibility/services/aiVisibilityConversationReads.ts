import { aiEngineIsDiagnosticApi } from "@/shared/ai-visibility";
import { groupByProp } from "remeda";
import type {
  AiFollowup,
  AiObservationRow,
  AiRun,
  AiRunProviderUsage,
} from "@/shared/ai-visibility";
import { AiVisibilityConversationRepository as conversations } from "../repositories/aiVisibilityConversationRepository";
import { legacyFollowupBilling } from "./aiVisibilityLegacyBilling";

export function publicFollowupStatus(
  status: AiFollowup["status"],
  requiresVerification: boolean,
  verification: string | null,
): AiFollowup["status"] {
  return requiresVerification &&
    status === "completed" &&
    verification !== "verified"
    ? "unavailable"
    : status;
}

export async function getConversationDetails(ids: string[]) {
  const { followups, sources, operations } =
    await conversations.getDetails(ids);
  const byObservation = groupByProp(sources, "observationId");
  const operationRows = groupByProp(operations ?? [], "observationId");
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
      ...(row.methodology === "openrouter" && {
        turns: (operationRows[row.observationId] ?? []).flatMap((op) =>
          op.step === 1 || op.step === 2
            ? [
                {
                  step: op.step,
                  chargeUsd: operationCharge(op),
                  nativeSearchUsed: op.nativeSearchUsed,
                  observedSearchCountry: op.observedSearchCountry,
                  status:
                    operationCharge(op) !== null
                      ? ("confirmed" as const)
                      : op.finalizedAt
                        ? ("unknown" as const)
                        : ("pending" as const),
                },
              ]
            : [],
        ),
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

function operationCharge(operation: {
  chargeUsdExact?: string | null;
  chargeMicros: number | null;
}): number | null {
  if (operation.chargeUsdExact != null) return Number(operation.chargeUsdExact);
  return operation.chargeMicros == null ? null : operation.chargeMicros / 1e6;
}

function totals(
  operations: {
    units: number | null;
    chargeMicros: number | null;
    chargeUsdExact?: string | null;
  }[],
  pendingDispatches: number,
) {
  let confirmedUnits = 0;
  let unknownOperations = pendingDispatches;
  let confirmedSubtotalUsd = 0;
  for (const operation of operations) {
    confirmedUnits += operation.units ?? 0;
    const charge = operationCharge(operation);
    if (charge === null && operation.units !== 0) unknownOperations++;
    else confirmedSubtotalUsd += charge ?? 0;
  }
  confirmedSubtotalUsd = Number(confirmedSubtotalUsd.toPrecision(15));
  return {
    confirmedUnits,
    unknownOperations,
    confirmedSubtotalUsd,
    confirmedChargeUsd: unknownOperations ? null : confirmedSubtotalUsd,
  };
}

function blankProgress() {
  return {
    expected: 0,
    completed: 0,
    failed: 0,
    pending: 0,
    verifiedExplanations: 0,
  };
}

export async function getRunConversationCosts(runId: string) {
  const captures = await conversations.listForRun(runId);
  if (!captures.length) return null;
  const operationRows = await conversations.listOperations(runId);
  const byObservation = groupByProp(operationRows, "observationId");
  const usage = new Map<
    string,
    Omit<
      AiRunProviderUsage,
      | "estimatedUsd"
      | "equivalentUsd"
      | "confirmedChargeUsd"
      | "confirmedSubtotalUsd"
    > & {
      estimatedMicros: number;
      equivalentMicros: number;
      chargeUsd: number | null;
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
  const geminiApi = blankProgress();
  const openaiApi = blankProgress();
  for (const {
    row,
    engine,
    methodology: provider,
    observationStatus,
  } of captures) {
    const visibleStatus = publicFollowupStatus(
      row.status,
      aiEngineIsDiagnosticApi(engine),
      row.modelVerification,
    );
    const status =
      visibleStatus === "reconciliation_required"
        ? "unconfirmed"
        : visibleStatus;
    followups[status]++;

    if (aiEngineIsDiagnosticApi(engine)) {
      const progress = engine === "gemini_api" ? geminiApi : openaiApi;
      progress.expected++;
      progress[observationStatus]++;
      if (row.status === "completed" && row.modelVerification === "verified")
        progress.verifiedExplanations++;
    }
    if (!provider) continue;
    const isOpenRouter = provider === "openrouter";
    if (!isOpenRouter && !Object.hasOwn(legacyFollowupBilling, provider))
      continue;
    const operations = byObservation[row.observationId] ?? [];
    if (isOpenRouter && row.priceMicros === 0 && !operations.length) continue;
    const { unit, units } = isOpenRouter
      ? { unit: "requests", units: 2 }
      : legacyFollowupBilling[provider];
    const summary = usage.get(provider) ?? {
      provider,
      unit,
      estimatedUnits: 0,
      confirmedUnits: 0,
      unknownOperations: 0,
      estimatedMicros: 0,
      equivalentMicros: 0,
      chargeUsd: null,
      chargeIncomplete: false,
    };
    if (row.priceMicros > 0 || !isOpenRouter) {
      summary.estimatedUnits += units;
      summary.estimatedMicros += (isOpenRouter ? 1 : units) * row.priceMicros;
    }
    if (isOpenRouter && row.status === "pending") {
      const remaining = Math.max(0, units - operations.length);
      summary.unknownOperations += remaining;
      summary.chargeIncomplete ||= remaining > 0;
    }
    for (const operation of operations) {
      if (operation.units === null) summary.unknownOperations++;
      else {
        summary.confirmedUnits += operation.units;
        if (!isOpenRouter)
          summary.equivalentMicros += operation.units * row.priceMicros;
      }
      const charge = operationCharge(operation);
      if (charge === null && operation.units !== 0)
        summary.chargeIncomplete = true;
      if (charge !== null)
        summary.chargeUsd = (summary.chargeUsd ?? 0) + charge;
    }
    usage.set(provider, summary);
  }
  return {
    followups,
    ...(geminiApi.expected > 0 && { geminiApi }),
    ...(openaiApi.expected > 0 && { openaiApi }),
    usageByEngine: (["gemini_api", "openai_api"] as const).flatMap((engine) => {
      const pairs = captures.filter((capture) => capture.engine === engine);
      if (!pairs.length) return [];
      const operations = operationRows.filter(
        (operation) => operation.engine === engine,
      );
      const pendingForStep = (step: number) =>
        pairs.filter(
          ({ row }) =>
            row.status === "pending" &&
            !byObservation[row.observationId]?.some((op) => op.step === step),
        ).length;
      return [
        {
          engine,
          provider: "openrouter" as const,
          estimatedUsd:
            pairs.reduce((sum, { row }) => sum + row.priceMicros, 0) / 1e6,
          ...totals(operations, pendingForStep(1) + pendingForStep(2)),
          turns: ([1, 2] as const).map((step) => ({
            step,
            ...totals(
              operations.filter((operation) => operation.step === step),
              pendingForStep(step),
            ),
          })),
        },
      ];
    }),
    usage: [...usage.values()].map(
      ({
        estimatedMicros,
        equivalentMicros,
        chargeUsd,
        chargeIncomplete,
        ...summary
      }) => {
        const confirmedSubtotalUsd =
          chargeUsd === null ? null : Number(chargeUsd.toPrecision(15));
        return {
          ...summary,
          estimatedUsd: estimatedMicros / 1e6,
          equivalentUsd:
            summary.provider === "openrouter" ? null : equivalentMicros / 1e6,
          ...(summary.provider !== "openrouter" &&
            chargeIncomplete &&
            confirmedSubtotalUsd !== null && { confirmedSubtotalUsd }),
          confirmedChargeUsd: chargeIncomplete ? null : confirmedSubtotalUsd,
        };
      },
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
          aiEngineIsDiagnosticApi(row.engine),
          followup.modelVerification,
        ),
      };
    }),
  };
}
