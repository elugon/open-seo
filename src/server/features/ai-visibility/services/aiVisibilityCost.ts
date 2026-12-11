import { usdMicros } from "@/shared/ai-visibility";
import type { ConfigurationRows } from "../repositories/AiVisibilityRepository";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { AiVisibilityError } from "./aiVisibilityErrors";
import { activeAiPrompts, aiScope } from "./aiVisibilityConfiguration";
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

async function quoteGeminiApi(
  tracker: ConfigurationRows["tracker"],
  observations: number,
  engine: DiagnosticApiEngine,
) {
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
  promptIds?: string[],
) {
  const scope = aiScope(config, promptIds);
  const legacyEngines = scope.engines.filter(
    (engine) => !aiEngineIsDiagnosticApi(engine),
  );
  const { tracker } = config;
  const [hosted, geminiApi, openaiApi, dataforseoReady] = await Promise.all([
    isHostedServerAuthMode(),
    tracker.geminiApiEnabled
      ? quoteGeminiApi(tracker, scope.prompts.length, "gemini_api")
      : null,
    tracker.openaiApiEnabled
      ? quoteGeminiApi(tracker, scope.prompts.length, "openai_api")
      : null,
    legacyEngines.length ? hasDataforseoAccess() : true,
  ]);
  const warnings: string[] = [];
  if (tracker.followupsEnabled)
    warnings.push(
      "Web conversation providers were retired. Web tracking uses DataForSEO.",
    );
  if ((geminiApi || openaiApi) && !dataforseoReady)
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
        (usdMicros(aiAnswerUsd(engine, "queued")) * observations) / 1e6,
      manualUsd: (usdMicros(aiAnswerUsd(engine, "live")) * observations) / 1e6,
    }));
  for (const [engine, api] of [
    ["gemini_api", geminiApi],
    ["openai_api", openaiApi],
  ] as const) {
    if (!api?.ready) continue;
    const usd = api.totalMicros / 1e6;
    providerBreakdown.push({
      engine,
      provider: "openrouter",
      observations,
      followups: observations,
      units: observations * 2,
      unit: "turns",
      scheduledUsd: usd,
      manualUsd: usd,
      searchUsd: api.searchUsd,
    });
  }
  const legacy = {
    scheduled: aiCostForAnswers(
      scope.prompts.flatMap(() => legacyEngines),
      hosted,
      "queued",
    ),
    manual: aiCostForAnswers(
      scope.prompts.flatMap(() => legacyEngines),
      hosted,
      "live",
    ),
  };
  const fullCost = (mode: keyof typeof legacy) => {
    const apiMicros =
      (geminiApi?.totalMicros ?? 0) + (openaiApi?.totalMicros ?? 0);
    return {
      ...legacy[mode],
      providerCostUsd:
        (usdMicros(legacy[mode].providerCostUsd) + apiMicros) / 1e6,
      costUsd: (usdMicros(legacy[mode].costUsd) + apiMicros) / 1e6,
    };
  };
  return {
    scope,
    hosted,
    dataforseoReady,
    warnings,
    geminiApi,
    openaiApi,
    providerBreakdown,
    legacy,
    scheduled: fullCost("scheduled"),
    manual: fullCost("manual"),
  };
}

/** Existing approvals may continue through settings edits that add no spend. */
export function geminiApiApprovalRequired(
  current: ConfigurationRows | null,
  next: ConfigurationRows,
  engine: DiagnosticApiEngine = "gemini_api",
) {
  const { tracker } = next;
  const enabled =
    engine === "gemini_api" ? "geminiApiEnabled" : "openaiApiEnabled";
  const cap =
    engine === "gemini_api"
      ? "geminiApiMaxCostMicros"
      : "openaiApiMaxCostMicros";
  if (!tracker[enabled]) return false;
  return (
    !current?.tracker[enabled] ||
    tracker[cap] !== current.tracker[cap] ||
    tracker.locationCode !== current.tracker.locationCode ||
    tracker.languageCode !== current.tracker.languageCode ||
    activeAiPrompts(next).length > activeAiPrompts(current).length
  );
}

export function requireGeminiApiQuote(
  quote: Awaited<ReturnType<typeof quoteAiCheck>>,
  capMicros?: number | null,
  engine: DiagnosticApiEngine = "gemini_api",
) {
  const geminiApi = engine === "gemini_api" ? quote.geminiApi : quote.openaiApi;
  const label = AI_ENGINE_LABELS[engine];
  if (!geminiApi?.ready)
    throw new AiVisibilityError(
      "PROVIDER_NOT_CONFIGURED",
      geminiApi?.reason ?? `Enable ${label} before collecting conversations.`,
    );
  if (
    capMicros !== undefined &&
    (capMicros === null || geminiApi.totalMicros > capMicros)
  )
    throw new AiVisibilityError(
      engine === "openai_api"
        ? "OPENAI_API_COST_LIMIT_EXCEEDED"
        : "GEMINI_API_COST_LIMIT_EXCEEDED",
      `Review the updated ${label} estimate and approve a new maximum before collecting conversations.`,
    );
  return geminiApi;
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
  const quote = await quoteAiCheck(config, input.promptIds);
  const {
    scope,
    hosted,
    geminiApi,
    openaiApi,
    scheduled: cost,
    manual: runNow,
  } = quote;
  const observations = scope.prompts.length * scope.engines.length;
  const followupsEnabled = !!config.tracker.followupsEnabled;
  const liveEngines = scope.engines.filter(aiEngineUsesModelApi);
  const scheduleInterval =
    input.scheduleInterval ?? current?.tracker.scheduleInterval ?? "weekly";
  const checksPerMonth = aiScheduledChecksPerMonth(scheduleInterval);
  const describeApi = (engine: DiagnosticApiEngine, api: typeof geminiApi) =>
    api
      ? {
          ready: api.ready,
          approvalRequired: geminiApiApprovalRequired(current, config, engine),
          reason: api.reason,
          pairUsd: api.pairMicros === null ? null : api.pairMicros / 1e6,
          estimatedUsd: api.totalMicros === null ? null : api.totalMicros / 1e6,
          searchUsd: api.searchUsd,
          observations: api.observations,
          legacyReady: quote.dataforseoReady,
          legacyScheduledUsd: quote.legacy.scheduled.costUsd,
          legacyManualUsd: quote.legacy.manual.costUsd,
        }
      : undefined;
  return {
    promptCount: scope.prompts.length,
    engineCount: scope.engines.length,
    observations,
    webReady: quote.dataforseoReady,
    ...(followupsEnabled || geminiApi || openaiApi
      ? {
          followupCount:
            (geminiApi?.observations ?? 0) + (openaiApi?.observations ?? 0),
          followupsReady:
            !followupsEnabled &&
            (geminiApi?.ready ?? true) &&
            (openaiApi?.ready ?? true),
          providerBreakdown: quote.providerBreakdown,
        }
      : {}),
    geminiApi: describeApi("gemini_api", geminiApi),
    openaiApi: describeApi("openai_api", openaiApi),
    ...cost,
    runNowCostUsd: runNow.costUsd,
    runNowCostCredits: runNow.costCredits,
    scheduleInterval,
    checksPerMonth,
    monthlyCostUsd: Math.round(cost.costUsd * checksPerMonth * 1e6) / 1e6,
    currency: "USD",
    warnings: [
      ...quote.warnings,
      ...(
        [
          ["gemini_api", geminiApi],
          ["openai_api", openaiApi],
        ] as const
      ).flatMap(([engine, api]) =>
        !api
          ? []
          : api.ready
            ? [
                `${AI_ENGINE_LABELS[engine]} prices two turns per prompt with a first-turn native search allowance. The actual charge can exceed the estimate.`,
              ]
            : [
                api.reason,
                `The subtotal excludes ${AI_ENGINE_LABELS[engine]} until it can be priced.`,
              ],
      ),
      hosted
        ? "Customer cost uses OpenSEO data credits, including the service markup."
        : followupsEnabled || geminiApi || openaiApi
          ? "Self-hosted: estimates use your provider unit prices. OpenSEO credits are not used."
          : "Self-hosted: cost estimates your own DataForSEO account charges. OpenSEO credits are not used.",
      `${geminiApi || openaiApi ? "API conversations are estimated separately from regular answers." : "One fresh answer per prompt and engine."} The estimate for "${aiScheduleLabel(scheduleInterval)}" assumes ${checksPerMonth} ${checksPerMonth === 1 ? "check" : "checks"} per month.`,
      ...(liveEngines.length
        ? [
            `${liveEngines.map((e) => AI_ENGINE_LABELS[e]).join(" and ")} ${liveEngines.length === 1 ? "uses" : "use"} live API pricing, which costs more per answer.`,
          ]
        : []),
      ...(!quote.dataforseoReady &&
      !followupsEnabled &&
      !geminiApi &&
      !openaiApi
        ? [
            "DataForSEO is not configured on this server. Setup is available; collection needs an operator to add its API key.",
          ]
        : []),
    ],
  };
}
