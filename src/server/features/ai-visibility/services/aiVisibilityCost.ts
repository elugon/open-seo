import { usdMicros } from "@/shared/ai-visibility";
import type { ConfigurationRows } from "../repositories/AiVisibilityRepository";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { AiVisibilityError } from "./aiVisibilityErrors";
import {
  activeAiPrompts,
  aiScope,
  aiExperimentRevision,
} from "./aiVisibilityConfiguration";
import { isHostedServerAuthMode } from "@/server/lib/runtime-env";
import {
  aiEngineUsesModelApi,
  aiEngineIsDiagnosticApi,
  type DiagnosticApiEngine,
  AI_ENGINE_LABELS,
  AI_LIVE_RECORD_COST_USD,
  AI_RECORD_COST_USD,
  type AiCostEstimate,
  type AiEngine,
} from "@/shared/ai-visibility";
import { llmResponseUsd } from "@/server/lib/dataforseo/pricing";
import {
  AUTUMN_SEO_DATA_CREDITS_PER_USD,
  creditsForProviderUsd,
} from "@/shared/billing";
import {
  aiScheduleLabel,
  aiScheduledChecksPerMonth,
} from "@/shared/ai-visibility-schedule";
import type { EstimateAiCostInput } from "@/types/schemas/ai-visibility";
import { projectPatch } from "./aiVisibilityMutation";
import { hasDataforseoAccess } from "@/server/lib/provider-access";
import { getGeminiApiPricing } from "../providers/geminiApiConversation";
import { getGeminiApiAccess } from "./aiVisibilityGeminiApiConfig";

/**
 * Raw DataForSEO USD for one answer. Claude and Perplexity always use the
 * model API. The other engines are live on Run now and queued otherwise.
 */
function aiAnswerUsd(
  engine: Exclude<AiEngine, DiagnosticApiEngine>,
  mode: "live" | "queued",
) {
  if (aiEngineUsesModelApi(engine)) return llmResponseUsd(engine, true);
  return mode === "live" ? AI_LIVE_RECORD_COST_USD : AI_RECORD_COST_USD;
}

/**
 * The customer's cost for a check, given one engine per answer: credits when
 * hosted, else provider USD.
 */
export function aiCostForAnswers(
  engines: AiEngine[],
  hosted: boolean,
  mode: "live" | "queued",
) {
  let providerUsd = 0;
  let costCredits = 0;
  for (const engine of engines) {
    if (aiEngineIsDiagnosticApi(engine)) continue;
    const usd = aiAnswerUsd(engine, mode);
    providerUsd += usd;
    costCredits += creditsForProviderUsd(usd);
  }
  const providerCostUsd = Math.round(providerUsd * 1e6) / 1e6;
  return {
    providerCostUsd,
    costCredits: hosted ? costCredits : 0,
    costUsd: hosted
      ? costCredits / AUTUMN_SEO_DATA_CREDITS_PER_USD
      : providerCostUsd,
  };
}

async function quoteOpenAiApi(
  tracker: ConfigurationRows["tracker"],
  observations: number,
) {
  const engine = "openai_api";
  const { access, reason } = await getGeminiApiAccess(tracker, engine);
  const pricing = access ? await getGeminiApiPricing(access, { engine }) : null;
  if (!pricing)
    return {
      ready: false,
      reason:
        reason ??
        "OpenRouter could not quote the selected model and native search.",
      pricing: null,
      observations,
      pairMicros: null,
      totalMicros: null,
      searchUsd: null,
    } as const;
  const pairMicros = Math.ceil(pricing.pairMaxUsd * 1e6);
  return {
    ready: true,
    reason: null,
    pricing,
    observations,
    pairMicros,
    totalMicros: pairMicros * observations,
    searchUsd: (usdMicros(pricing.searchAllowanceUsd) * observations) / 1e6,
  } as const;
}

export async function quoteAiCheck(
  config: ConfigurationRows,
  scope = aiScope(config),
  quotePermission = false,
) {
  // Scheduled collection always uses the entire web tracker. A manual selection
  // only changes the one-off quote, never the monthly budget.
  const scheduledPrompts = activeAiPrompts(config);
  const legacyEngines = scope.engines.filter(
    (engine) => !aiEngineIsDiagnosticApi(engine),
  );
  const { tracker } = config;
  const experiment = scope.engines.includes("openai_api");
  const [hosted, openaiApi, dataforseoReady] = await Promise.all([
    isHostedServerAuthMode(),
    experiment || quotePermission
      ? quoteOpenAiApi(tracker, scope.prompts.length)
      : null,
    legacyEngines.length ? hasDataforseoAccess() : true,
  ]);
  const warnings: string[] = [];
  if (tracker.followupsEnabled)
    warnings.push(
      "Web conversation providers were retired. Web tracking uses DataForSEO.",
    );
  if (openaiApi && !dataforseoReady)
    warnings.push("DataForSEO is required for regular tracking.");
  const observations = scope.prompts.length;
  const providerBreakdown: NonNullable<AiCostEstimate["providerBreakdown"]> =
    legacyEngines.map((engine) => ({
      engine,
      observations,
      provider: "dataforseo",
      followups: 0,
      units: observations,
      unit: "answers",
      scheduledUsd:
        (usdMicros(aiAnswerUsd(engine, "queued")) * scheduledPrompts.length) /
        1e6,
      manualUsd: (usdMicros(aiAnswerUsd(engine, "live")) * observations) / 1e6,
    }));
  if (experiment && openaiApi?.ready) {
    providerBreakdown.push({
      engine: "openai_api",
      provider: "openrouter",
      observations,
      followups: observations,
      units: observations * 2,
      unit: "turns",
      scheduledUsd: 0,
      manualUsd: openaiApi.totalMicros / 1e6,
      searchUsd: openaiApi.searchUsd,
    });
  }
  const legacy = {
    scheduled: aiCostForAnswers(
      scheduledPrompts.flatMap(() => legacyEngines),
      hosted,
      "queued",
    ),
    manual: aiCostForAnswers(
      scope.prompts.flatMap(() => legacyEngines),
      hosted,
      "live",
    ),
  };
  const apiMicros = experiment ? (openaiApi?.totalMicros ?? 0) : 0;
  return {
    scope,
    hosted,
    dataforseoReady,
    warnings,
    openaiApi,
    providerBreakdown,
    legacy,
    scheduled: legacy.scheduled,
    manual: {
      ...legacy.manual,
      providerCostUsd:
        (usdMicros(legacy.manual.providerCostUsd) + apiMicros) / 1e6,
      costUsd: (usdMicros(legacy.manual.costUsd) + apiMicros) / 1e6,
    },
  };
}

/** A saved limit permits an experiment. It never schedules a purchase. */
export function openAiApprovalRequired(
  current: ConfigurationRows | null,
  next: ConfigurationRows,
) {
  return (
    next.tracker.openaiApiEnabled &&
    (!current?.tracker.openaiApiEnabled ||
      next.tracker.openaiApiMaxCostMicros !==
        current.tracker.openaiApiMaxCostMicros)
  );
}

export function requireOpenAiQuote(
  api: Awaited<ReturnType<typeof quoteOpenAiApi>>,
  capMicros: number | null,
) {
  if (!api.ready)
    throw new AiVisibilityError("PROVIDER_NOT_CONFIGURED", api.reason);
  if (capMicros === null || api.totalMicros > capMicros)
    throw new AiVisibilityError(
      "OPENAI_API_COST_LIMIT_EXCEEDED",
      "Review the updated OpenAI API estimate and approve a new maximum before collecting conversations.",
    );
  return api;
}

export async function approveOpenAiLimit(config: ConfigurationRows) {
  const api = await quoteOpenAiApi(
    config.tracker,
    aiScope(config).prompts.length,
  );
  requireOpenAiQuote(api, config.tracker.openaiApiMaxCostMicros);
}

function needsApproval(
  openaiApi: Awaited<ReturnType<typeof quoteOpenAiApi>> | null,
  maxMicros: number | null,
  approvalRequired: boolean,
) {
  return (
    openaiApi &&
    (approvalRequired ||
      maxMicros === null ||
      (openaiApi.ready && openaiApi.totalMicros > maxMicros))
  );
}

export async function estimateCost(
  input: EstimateAiCostInput,
): Promise<AiCostEstimate> {
  const current = await repo.getConfiguration(input.projectId);
  const config = input.patch
    ? (await projectPatch(input.projectId, input.patch, current)).rows
    : current;
  if (!config)
    throw new AiVisibilityError(
      "TRACKER_REQUIRED",
      "Set your project's website and pass proposed prompts, or save tracking before estimating.",
    );
  if (input.experiment && input.patch)
    throw new AiVisibilityError(
      "INVALID_PROMPT_SELECTION",
      "Save tracker changes before estimating a manual experiment.",
    );
  const approvalRequired =
    openAiApprovalRequired(current, config) ||
    (input.patch?.openaiApiEnabled === true &&
      input.patch.openaiApiMaxCostUsd === undefined);
  if (approvalRequired && input.promptIds)
    throw new AiVisibilityError(
      "INVALID_PROMPT_SELECTION",
      "Estimate the OpenAI API permission across all active prompts before selecting a manual experiment.",
    );
  const quote = await quoteAiCheck(
    config,
    aiScope(config, input.promptIds, input.experiment),
    approvalRequired,
  );
  const { scope, hosted, openaiApi, scheduled: cost, manual: runNow } = quote;
  const observations = scope.prompts.length * scope.engines.length;
  const followupsEnabled = !!config.tracker.followupsEnabled;
  const liveEngines = scope.engines.filter(aiEngineUsesModelApi);
  const scheduleInterval =
    input.scheduleInterval ?? current?.tracker.scheduleInterval ?? "weekly";
  const checksPerMonth = aiScheduledChecksPerMonth(scheduleInterval);
  const apiApproval = needsApproval(
    openaiApi,
    config.tracker.openaiApiMaxCostMicros,
    approvalRequired,
  );
  return {
    experimentRevision:
      input.experiment &&
      openaiApi?.ready &&
      !apiApproval &&
      quote.dataforseoReady
        ? await aiExperimentRevision(
            config,
            scope,
            await repo.getProject(input.projectId),
          )
        : undefined,
    promptCount: scope.prompts.length,
    engineCount: scope.engines.length,
    observations,
    webReady: quote.dataforseoReady,
    ...(followupsEnabled || openaiApi
      ? {
          followupCount: input.experiment ? scope.prompts.length : 0,
          followupsReady:
            !!openaiApi?.ready && !(input.experiment && apiApproval),
          providerBreakdown: quote.providerBreakdown,
        }
      : {}),
    openaiApi: openaiApi
      ? {
          ready: openaiApi.ready,
          approvalRequired: !!apiApproval,
          reason: openaiApi.reason,
          pairUsd:
            openaiApi.pairMicros === null ? null : openaiApi.pairMicros / 1e6,
          estimatedUsd:
            openaiApi.totalMicros === null ? null : openaiApi.totalMicros / 1e6,
          searchUsd: openaiApi.searchUsd,
          observations: openaiApi.observations,
          legacyReady: quote.dataforseoReady,
          legacyScheduledUsd: quote.legacy.scheduled.costUsd,
          legacyManualUsd: quote.legacy.manual.costUsd,
        }
      : undefined,
    ...cost,
    runNowCostUsd: runNow.costUsd,
    runNowCostCredits: runNow.costCredits,
    scheduleInterval,
    checksPerMonth,
    monthlyCostUsd: Math.round(cost.costUsd * checksPerMonth * 1e6) / 1e6,
    currency: "USD",
    warnings: [
      ...quote.warnings,
      ...(openaiApi
        ? openaiApi.ready
          ? [
              input.experiment
                ? "This manual check adds two OpenAI API turns per prompt. The actual charge can exceed the estimate."
                : "The OpenAI API permission estimate is separate from all tracking costs. No experiment is selected.",
            ]
          : [
              openaiApi.reason,
              "The subtotal excludes OpenAI API until it can be priced.",
            ]
        : []),
      hosted
        ? "Customer cost uses OpenSEO data credits, including the service markup."
        : followupsEnabled || openaiApi
          ? "Self-hosted: estimates use your provider unit prices. OpenSEO credits are not used."
          : "Self-hosted: cost estimates your own DataForSEO account charges. OpenSEO credits are not used.",
      `Scheduled checks collect web answers only. The estimate for "${aiScheduleLabel(scheduleInterval)}" assumes ${checksPerMonth} ${checksPerMonth === 1 ? "check" : "checks"} per month.`,
      ...(liveEngines.length
        ? [
            `${liveEngines.map((e) => AI_ENGINE_LABELS[e]).join(" and ")} ${liveEngines.length === 1 ? "uses" : "use"} live API pricing, which costs more per answer.`,
          ]
        : []),
      ...(!quote.dataforseoReady && !followupsEnabled && !openaiApi
        ? [
            "DataForSEO is not configured on this server. Setup is available; collection needs an operator to add its API key.",
          ]
        : []),
    ],
  };
}
