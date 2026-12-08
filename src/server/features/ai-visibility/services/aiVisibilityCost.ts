import {
  followupMarket,
  followupOffer,
  supportsFollowup,
  type FollowupEngine,
} from "./aiVisibilityFollowupConfig";
import { usdMicros } from "@/shared/ai-visibility";
import type { ConfigurationRows } from "../repositories/AiVisibilityRepository";
import { AiVisibilityRepository as repo } from "../repositories/AiVisibilityRepository";
import { AiVisibilityError } from "./aiVisibilityErrors";
import { aiScope } from "./aiVisibilityConfiguration";
import { isHostedServerAuthMode } from "@/server/lib/runtime-env";
import {
  aiEngineUsesModelApi,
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
import { scheduledChecksPerMonth } from "@/shared/rank-tracking";
import type { EstimateAiCostInput } from "@/types/schemas/ai-visibility";
import { projectPatch } from "./aiVisibilityMutation";
import { hasDataforseoAccess } from "@/server/lib/provider-access";

/**
 * Raw DataForSEO USD for one answer. Claude and Perplexity always use the
 * model API. The other engines are live on Run now and queued otherwise.
 */
function aiAnswerUsd(engine: AiEngine, mode: "live" | "queued") {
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

export async function quoteAiCheck(
  config: ConfigurationRows,
  promptIds?: string[],
) {
  const scope = aiScope(config, promptIds);
  const hosted = await isHostedServerAuthMode();
  const providers = new Map<
    FollowupEngine,
    NonNullable<Awaited<ReturnType<typeof followupOffer>> & { reason: null }>
  >();
  const warnings: string[] = [];
  if (config.tracker.followupsEnabled) {
    const country = await followupMarket(config.tracker);
    const engines = scope.engines.filter(supportsFollowup);
    if (!country)
      warnings.push(
        "Explanations are not enabled for this installation, country and language.",
      );
    if (!engines.length)
      warnings.push(
        "Select ChatGPT, Gemini or Google AI Mode to collect explanations.",
      );
    if (country) {
      for (const engine of engines) {
        const offer = await followupOffer(engine, country);
        if (offer.reason !== null)
          warnings.push(`${AI_ENGINE_LABELS[engine]}: ${offer.reason}`);
        else providers.set(engine, offer);
      }
    }
  }
  if (
    config.tracker.followupsEnabled &&
    scope.engines.some((engine) => !supportsFollowup(engine)) &&
    !(await hasDataforseoAccess())
  )
    warnings.push(
      "DataForSEO is required for the selected engines without explanations.",
    );
  const pricedEngines = scope.engines.filter(
    (engine) =>
      !config.tracker.followupsEnabled ||
      !supportsFollowup(engine) ||
      providers.has(engine),
  );
  if (warnings.length)
    warnings.push(
      "The displayed subtotal excludes unsupported or unpriced providers. The check cannot start until every selected engine is ready.",
    );
  const providerBreakdown = pricedEngines.map((engine) => {
    const offer = supportsFollowup(engine) ? providers.get(engine) : undefined;
    const observations = scope.prompts.length;
    return {
      engine,
      observations,
      provider: offer?.provider ?? "dataforseo",
      followups: offer ? observations : 0,
      units: observations * (offer?.units ?? 1),
      unit: offer?.unit ?? "answers",
      scheduledUsd:
        ((offer
          ? offer.priceMicros * offer.units
          : usdMicros(aiAnswerUsd(engine, "queued"))) *
          observations) /
        1e6,
      manualUsd:
        ((offer
          ? offer.priceMicros * offer.units
          : usdMicros(aiAnswerUsd(engine, "live"))) *
          observations) /
        1e6,
    };
  });
  const forMode = (mode: "live" | "queued") => {
    const legacy = aiCostForAnswers(
      scope.prompts.flatMap(() =>
        pricedEngines.filter(
          (engine) => !supportsFollowup(engine) || !providers.has(engine),
        ),
      ),
      hosted,
      mode,
    );
    const providerMicros = [...providers.values()].reduce(
      (total, offer) =>
        total + offer.priceMicros * offer.units * scope.prompts.length,
      0,
    );
    return {
      providerCostUsd:
        (usdMicros(legacy.providerCostUsd) + providerMicros) / 1e6,
      costUsd: (usdMicros(legacy.costUsd) + providerMicros) / 1e6,
      costCredits: legacy.costCredits,
    };
  };
  return {
    scope,
    hosted,
    providers,
    warnings,
    providerBreakdown,
    scheduled: forMode("queued"),
    manual: forMode("live"),
  };
}

export function requireFollowupQuote(
  quote: Awaited<ReturnType<typeof quoteAiCheck>>,
  capMicros?: number | null,
  mode: "scheduled" | "manual" = "scheduled",
) {
  if (quote.warnings.length)
    throw new AiVisibilityError(
      "PROVIDER_NOT_CONFIGURED",
      quote.warnings.join(" "),
    );
  if (
    capMicros !== undefined &&
    (capMicros === null || usdMicros(quote[mode].costUsd) > capMicros)
  )
    throw new AiVisibilityError(
      "COST_LIMIT_EXCEEDED",
      "Review the updated estimate and approve a new maximum before collecting explanations.",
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
  const quote = await quoteAiCheck(config, input.promptIds);
  const { scope, hosted, scheduled: cost, manual: runNow } = quote;
  const observations = scope.prompts.length * scope.engines.length;
  const followupsEnabled = !!config.tracker.followupsEnabled;
  const liveEngines = scope.engines.filter(aiEngineUsesModelApi);
  const scheduleInterval =
    input.scheduleInterval ?? current?.tracker.scheduleInterval ?? "weekly";
  const checksPerMonth = scheduledChecksPerMonth(scheduleInterval);
  return {
    promptCount: scope.prompts.length,
    engineCount: scope.engines.length,
    observations,
    ...(followupsEnabled
      ? {
          followupCount:
            scope.prompts.length *
            scope.engines.filter(supportsFollowup).length,
          followupsReady: !quote.warnings.length,
          providerBreakdown: quote.providerBreakdown,
        }
      : {}),
    ...cost,
    runNowCostUsd: runNow.costUsd,
    runNowCostCredits: runNow.costCredits,
    scheduleInterval,
    checksPerMonth,
    monthlyCostUsd: Math.round(cost.costUsd * checksPerMonth * 1e6) / 1e6,
    currency: "USD",
    warnings: [
      ...quote.warnings,
      hosted
        ? "Customer cost uses OpenSEO data credits, including the service markup."
        : followupsEnabled
          ? "Self-hosted: estimates use your provider unit prices. OpenSEO credits are not used."
          : "Self-hosted: cost estimates your own DataForSEO account charges. OpenSEO credits are not used.",
      `${followupsEnabled ? "One initial answer and one explanation per supported prompt and engine." : "One fresh answer per prompt and engine."} The ${scheduleInterval} estimate assumes ${checksPerMonth} ${checksPerMonth === 1 ? "check" : "checks"} per month.`,
      ...(liveEngines.length
        ? [
            `${liveEngines.map((e) => AI_ENGINE_LABELS[e]).join(" and ")} ${liveEngines.length === 1 ? "uses" : "use"} live API pricing, which costs more per answer.`,
          ]
        : []),
      ...((!followupsEnabled ||
        quote.providerBreakdown.some((row) => row.provider === "dataforseo")) &&
      !(await hasDataforseoAccess())
        ? [
            "DataForSEO is not configured on this server. Setup is available; collection needs an operator to add its API key.",
          ]
        : []),
    ],
  };
}
