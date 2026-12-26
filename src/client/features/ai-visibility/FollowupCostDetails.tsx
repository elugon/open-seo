import {
  AI_ENGINE_LABELS,
  type AiCostEstimate,
  type AiTracker,
} from "@/shared/ai-visibility";
import {
  aiTrackerPatchSchema,
  type AiTrackerPatch,
} from "@/types/schemas/ai-visibility";

function followupCostApproval(
  estimate: AiCostEstimate,
  tracker: AiTracker | null,
  patch: AiTrackerPatch,
) {
  const enabled = patch.followupsEnabled ?? tracker?.followupsEnabled ?? false;
  // Revoking a permission must remain possible without credentials or a new cap.
  if (
    !enabled ||
    patch.geminiApiEnabled === false ||
    patch.openaiApiEnabled === false
  )
    return { blocked: false, approvedMax: undefined, error: null };

  if ((estimate.webReady ?? estimate.followupsReady) !== true)
    return { blocked: true, approvedMax: undefined, error: null };

  const currentMax = tracker?.followupsMaxCostUsd ?? 0;
  const scheduledCost = estimate.costUsd;
  const approvedMax = scheduledCost > currentMax ? scheduledCost : undefined;
  if (currentMax === 0 && !approvedMax)
    return {
      blocked: true,
      approvedMax,
      error: estimate.observations
        ? "A positive estimate is required. Check the configured provider rates."
        : "Add an active prompt to estimate the first check.",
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

function apiCostApproval(estimate: AiCostEstimate, patch: AiTrackerPatch) {
  // Existing permissions do not authorize a new quote when editing web tracking.
  if (!patch.openaiApiEnabled)
    return { blocked: false, approvedMax: undefined, error: null };

  const api = estimate.openaiApi;
  const amount = api?.estimatedUsd;
  if (!api?.ready || amount == null || amount <= 0)
    return {
      blocked: true,
      approvedMax: undefined,
      error:
        api && !api.ready
          ? null
          : "A positive estimate is required for OpenAI API experiments.",
    };

  const validCap =
    aiTrackerPatchSchema.shape.openaiApiMaxCostUsd.safeParse(amount).success;
  return {
    blocked: !validCap,
    approvedMax: validCap ? amount : undefined,
    error: validCap
      ? null
      : "The OpenAI API estimate exceeds the allowed maximum per experiment.",
  };
}

export function reviewTrackerCost(
  estimate: AiCostEstimate,
  tracker: AiTracker | null,
  patch: AiTrackerPatch,
) {
  const followup = followupCostApproval(estimate, tracker, patch);
  const openaiApi = apiCostApproval(estimate, patch);
  return {
    followup,
    openaiApi,
    blocked: followup.blocked || openaiApi.blocked,
    needsApproval:
      followup.approvedMax !== undefined || openaiApi.approvedMax !== undefined,
    patch: {
      ...patch,
      followupsMaxCostUsd: followup.approvedMax ?? patch.followupsMaxCostUsd,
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
  const pilot = estimate.openaiApi;
  return (
    <>
      {(estimate.webReady ?? estimate.followupsReady) === false && (
        <ul className="space-y-1 rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
          {estimate.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {manual && pilot?.legacyReady && (
        <p className="text-sm text-muted-foreground">
          Web tracking estimate{" "}
          <strong>{followupCostUsd(pilot.legacyManualUsd)}</strong>
        </p>
      )}
      {pilot && (
        <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
          <h3 className="font-medium">
            {AI_ENGINE_LABELS.openai_api} · Manual experiment
          </h3>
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
                  <>Search allowance {followupCostUsd(pilot.searchUsd)}. </>
                )}
                Actual charges can exceed this estimate if the provider runs
                additional searches.
              </p>
            </>
          )}
        </div>
      )}
    </>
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
      <FollowupCapReview approval={approval.openaiApi} experiment />
    </>
  );
}

function FollowupCapReview({
  approval,
  experiment = false,
}: {
  approval: ReturnType<typeof followupCostApproval>;
  experiment?: boolean;
}) {
  if (approval.error)
    return <p className="text-sm text-muted-foreground">{approval.error}</p>;
  if (approval.blocked || approval.approvedMax === undefined) return null;

  return (
    <p className="rounded-lg bg-muted/60 p-3 text-sm">
      Saving sets the maximum estimated cost{" "}
      {experiment ? "per OpenAI API experiment" : "per scheduled check"} to{" "}
      <strong>{followupCostUsd(approval.approvedMax)} USD</strong>.{" "}
      {experiment
        ? "Experiments require separate confirmation and never run on a schedule."
        : "A check is skipped if its estimate exceeds this amount."}{" "}
      Provider charges can vary.
    </p>
  );
}
