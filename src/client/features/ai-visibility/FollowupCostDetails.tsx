import {
  AI_ENGINE_LABELS,
  type AiCostEstimate,
  type AiTracker,
  type DiagnosticApiEngine,
} from "@/shared/ai-visibility";
import {
  aiTrackerPatchSchema,
  type AiTrackerPatch,
} from "@/types/schemas/ai-visibility";
import { EngineLabel } from "./EngineLabel";

function followupCostApproval(
  estimate: AiCostEstimate,
  tracker: AiTracker | null,
  patch: AiTrackerPatch,
) {
  const enabled = patch.followupsEnabled ?? tracker?.followupsEnabled ?? false;
  if (!enabled) return { blocked: false, approvedMax: undefined, error: null };

  if (
    ((estimate.geminiApi ?? estimate.openaiApi)?.legacyReady ??
      estimate.followupsReady) !== true
  )
    return { blocked: true, approvedMax: undefined, error: null };

  const currentMax = tracker?.followupsMaxCostUsd ?? 0;
  const scheduledCost =
    (estimate.geminiApi ?? estimate.openaiApi)?.legacyScheduledUsd ??
    estimate.costUsd;
  const approvedMax = scheduledCost > currentMax ? scheduledCost : undefined;
  if (currentMax === 0 && !approvedMax)
    return {
      blocked: true,
      approvedMax,
      error: estimate.observations
        ? "A positive estimate is required. Check the configured provider rates."
        : "Add an active prompt to estimate the first check with explanations.",
    };

  const validCap =
    aiTrackerPatchSchema.shape.followupsMaxCostUsd.safeParse(
      approvedMax,
    ).success;
  return {
    blocked: !validCap,
    approvedMax,
    error: validCap
      ? null
      : "The estimate exceeds the allowed maximum per scheduled check.",
  };
}

function apiCostApproval(
  engine: DiagnosticApiEngine,
  estimate: AiCostEstimate,
  tracker: AiTracker | null,
  patch: AiTrackerPatch,
) {
  const isGemini = engine === "gemini_api";
  const configField = isGemini ? "geminiApiEnabled" : "openaiApiEnabled";
  const maxField = isGemini ? "geminiApiMaxCostUsd" : "openaiApiMaxCostUsd";
  const enabled = patch[configField] ?? tracker?.[configField] ?? false;
  const label = AI_ENGINE_LABELS[engine];
  if (!enabled) return { blocked: false, approvedMax: undefined, error: null };

  const pilot = isGemini ? estimate.geminiApi : estimate.openaiApi;
  if (pilot && !pilot.ready)
    return {
      blocked: pilot.approvalRequired !== false,
      approvedMax: undefined,
      error: null,
    };
  const amount = pilot?.estimatedUsd;
  if (
    amount === 0 &&
    pilot?.observations === 0 &&
    pilot.approvalRequired === false &&
    tracker?.[configField] &&
    (tracker[maxField] ?? 0) > 0
  )
    return { blocked: false, approvedMax: undefined, error: null };

  if (amount == null || amount <= 0)
    return {
      blocked: true,
      approvedMax: undefined,
      error: `A positive estimate is required for ${label}.`,
    };

  const approvedMax =
    (pilot?.approvalRequired ?? false) || amount > (tracker?.[maxField] ?? 0)
      ? amount
      : undefined;
  const validCap =
    aiTrackerPatchSchema.shape[maxField].safeParse(approvedMax).success;
  return {
    blocked: !validCap,
    approvedMax,
    error: validCap
      ? null
      : `The ${label} estimate exceeds the allowed maximum per scheduled check.`,
  };
}

export function reviewTrackerCost(
  estimate: AiCostEstimate,
  tracker: AiTracker | null,
  patch: AiTrackerPatch,
) {
  const followup = followupCostApproval(estimate, tracker, patch);
  const geminiApi = apiCostApproval("gemini_api", estimate, tracker, patch);
  const openaiApi = apiCostApproval("openai_api", estimate, tracker, patch);
  return {
    followup,
    geminiApi,
    openaiApi,
    blocked: followup.blocked || geminiApi.blocked || openaiApi.blocked,
    needsApproval:
      followup.approvedMax !== undefined ||
      geminiApi.approvedMax !== undefined ||
      openaiApi.approvedMax !== undefined,
    patch: {
      ...patch,
      followupsMaxCostUsd: followup.approvedMax ?? patch.followupsMaxCostUsd,
      geminiApiMaxCostUsd: geminiApi.approvedMax ?? patch.geminiApiMaxCostUsd,
      openaiApiMaxCostUsd: openaiApi.approvedMax ?? patch.openaiApiMaxCostUsd,
    },
  };
}

const providerLabels: Record<string, string> = {
  apify: "Apify",
  brightdata: "Bright Data",
  dataforseo: "DataForSEO",
  openrouter: "OpenRouter",
  serpapi: "SerpApi",
};

export function followupProviderLabel(provider: string) {
  return providerLabels[provider] ?? provider;
}

export function followupCostUsd(amount: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 12,
  }).format(amount);
}

export function FollowupCostDetails({
  estimate,
  manual = false,
}: {
  estimate: AiCostEstimate;
  manual?: boolean;
}) {
  const webQuote = estimate.geminiApi ?? estimate.openaiApi;
  return (
    <>
      <WebFollowupCostDetails estimate={estimate} manual={manual} />
      {webQuote?.legacyReady && (
        <p className="text-sm text-muted-foreground">
          Web tracking estimate{" "}
          <strong>
            {followupCostUsd(
              manual ? webQuote.legacyManualUsd : webQuote.legacyScheduledUsd,
            )}
          </strong>
        </p>
      )}
      {(
        [
          { engine: "gemini_api", quote: estimate.geminiApi },
          { engine: "openai_api", quote: estimate.openaiApi },
        ] as const
      ).map(
        ({ engine, quote: pilot }) =>
          pilot && (
            <div
              key={engine}
              className="space-y-2 rounded-lg border border-border p-3 text-sm"
            >
              <h3 className="font-medium">{AI_ENGINE_LABELS[engine]}</h3>
              {!pilot.ready || pilot.estimatedUsd == null ? (
                <p className="text-muted-foreground">
                  {pilot.reason ?? "A cost estimate is unavailable."}
                </p>
              ) : (
                <>
                  <p>
                    {pilot.observations}{" "}
                    {pilot.observations === 1 ? "prompt" : "prompts"} ·{" "}
                    <strong>{followupCostUsd(pilot.estimatedUsd)}</strong>{" "}
                    estimated.
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {pilot.pairUsd != null && (
                      <>
                        {followupCostUsd(pilot.pairUsd)} per two-turn
                        conversation.{" "}
                      </>
                    )}
                    {pilot.searchUsd != null && (
                      <>
                        Search allowance: {followupCostUsd(pilot.searchUsd)}.
                        The provider may run additional searches and increase
                        the actual charge.
                      </>
                    )}
                  </p>
                </>
              )}
            </div>
          ),
      )}
    </>
  );
}

function WebFollowupCostDetails({
  estimate,
  manual,
}: {
  estimate: AiCostEstimate;
  manual: boolean;
}) {
  if (
    ((estimate.geminiApi ?? estimate.openaiApi)?.legacyReady ??
      estimate.followupsReady) === false
  ) {
    return (
      <ul className="space-y-1 rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
        {estimate.warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    );
  }
  const providers = estimate.providerBreakdown?.filter(
    ({ provider }) => provider !== "openrouter",
  );
  if (!providers?.length) return null;
  const followupCount = providers.reduce(
    (sum, line) => sum + line.followups,
    0,
  );
  if (!followupCount) return null;

  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <h3 className="font-medium">Provider estimates</h3>
      <p className="text-muted-foreground">
        {followupCount}{" "}
        {followupCount === 1 ? "answer includes" : "answers include"} a
        follow-up asking the AI to explain its answer.
      </p>
      <ul className="divide-y divide-border">
        {providers.map((line) => (
          <li
            key={`${line.engine}:${line.provider}`}
            className="flex items-start justify-between gap-3 py-2"
          >
            <div className="space-y-0.5">
              <EngineLabel engine={line.engine} />
              <p className="text-xs text-muted-foreground">
                {followupProviderLabel(line.provider)} · {line.units}{" "}
                {line.unit}
              </p>
            </div>
            <span className="whitespace-nowrap tabular-nums">
              {followupCostUsd(manual ? line.manualUsd : line.scheduledUsd)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function TrackerCapReview({
  approval,
}: {
  approval: ReturnType<typeof reviewTrackerCost>;
}) {
  return (
    <>
      <FollowupCapReview approval={approval.followup} />
      <FollowupCapReview approval={approval.geminiApi} engine="gemini_api" />
      <FollowupCapReview approval={approval.openaiApi} engine="openai_api" />
    </>
  );
}

function FollowupCapReview({
  approval,
  engine,
}: {
  approval: ReturnType<typeof followupCostApproval>;
  engine?: DiagnosticApiEngine;
}) {
  if (approval.error)
    return <p className="text-sm text-muted-foreground">{approval.error}</p>;
  if (approval.blocked || approval.approvedMax === undefined) return null;

  return (
    <p className="rounded-lg bg-muted/60 p-3 text-sm">
      Saving sets the maximum estimated cost{" "}
      {engine ? `for ${AI_ENGINE_LABELS[engine]} ` : ""}per scheduled check to{" "}
      <strong>{followupCostUsd(approval.approvedMax)} USD</strong>.{" "}
      {engine
        ? `${AI_ENGINE_LABELS[engine]} is skipped if its estimate exceeds this amount.`
        : "A check is skipped if its estimate exceeds this amount."}{" "}
      Provider charges can vary.
    </p>
  );
}
