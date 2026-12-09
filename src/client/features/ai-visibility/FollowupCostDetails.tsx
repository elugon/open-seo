import type { AiCostEstimate, AiTracker } from "@/shared/ai-visibility";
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

  if ((estimate.geminiApi?.legacyReady ?? estimate.followupsReady) !== true)
    return { blocked: true, approvedMax: undefined, error: null };

  const currentMax = tracker?.followupsMaxCostUsd ?? 0;
  const scheduledCost =
    estimate.geminiApi?.legacyScheduledUsd ?? estimate.costUsd;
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

function geminiApiCostApproval(
  estimate: AiCostEstimate,
  tracker: AiTracker | null,
  patch: AiTrackerPatch,
) {
  const enabled = patch.geminiApiEnabled ?? tracker?.geminiApiEnabled ?? false;
  if (!enabled) return { blocked: false, approvedMax: undefined, error: null };

  const pilot = estimate.geminiApi;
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
    tracker?.geminiApiEnabled &&
    (tracker.geminiApiMaxCostUsd ?? 0) > 0
  )
    return { blocked: false, approvedMax: undefined, error: null };

  if (amount == null || amount <= 0)
    return {
      blocked: true,
      approvedMax: undefined,
      error: "A positive estimate is required for Gemini API.",
    };

  const approvedMax =
    amount > (tracker?.geminiApiMaxCostUsd ?? 0) ? amount : undefined;
  const validCap =
    aiTrackerPatchSchema.shape.geminiApiMaxCostUsd.safeParse(
      approvedMax,
    ).success;
  return {
    blocked: !validCap,
    approvedMax,
    error: validCap
      ? null
      : "The Gemini API estimate exceeds the allowed maximum per scheduled check.",
  };
}

export function reviewTrackerCost(
  estimate: AiCostEstimate,
  tracker: AiTracker | null,
  patch: AiTrackerPatch,
) {
  const followup = followupCostApproval(estimate, tracker, patch);
  const geminiApi = geminiApiCostApproval(estimate, tracker, patch);
  return {
    followup,
    geminiApi,
    blocked: followup.blocked || geminiApi.blocked,
    needsApproval:
      followup.approvedMax !== undefined || geminiApi.approvedMax !== undefined,
    patch: {
      ...patch,
      followupsMaxCostUsd: followup.approvedMax ?? patch.followupsMaxCostUsd,
      geminiApiMaxCostUsd: geminiApi.approvedMax ?? patch.geminiApiMaxCostUsd,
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
    maximumFractionDigits: 6,
  }).format(amount);
}

export function FollowupCostDetails({
  estimate,
  manual = false,
}: {
  estimate: AiCostEstimate;
  manual?: boolean;
}) {
  const pilot = estimate.geminiApi;
  return (
    <>
      <WebFollowupCostDetails estimate={estimate} manual={manual} />
      {pilot?.legacyReady && (
        <p className="text-sm text-muted-foreground">
          Web tracking estimate{" "}
          <strong>
            {followupCostUsd(
              manual ? pilot.legacyManualUsd : pilot.legacyScheduledUsd,
            )}
          </strong>
        </p>
      )}
      {pilot && (
        <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
          <h3 className="font-medium">Gemini API · OpenRouter</h3>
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
                    Search allowance: {followupCostUsd(pilot.searchUsd)}. Google
                    can run additional searches, which may increase the actual
                    charge.
                  </>
                )}
              </p>
            </>
          )}
        </div>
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
  if ((estimate.geminiApi?.legacyReady ?? estimate.followupsReady) === false) {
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
      <FollowupCapReview approval={approval.geminiApi} geminiApi />
    </>
  );
}

function FollowupCapReview({
  approval,
  geminiApi = false,
}: {
  approval: ReturnType<typeof followupCostApproval>;
  geminiApi?: boolean;
}) {
  if (approval.error)
    return <p className="text-sm text-muted-foreground">{approval.error}</p>;
  if (approval.blocked || approval.approvedMax === undefined) return null;

  return (
    <p className="rounded-lg bg-muted/60 p-3 text-sm">
      Saving sets the maximum estimated cost{" "}
      {geminiApi ? "for Gemini API " : ""}per scheduled check to{" "}
      <strong>{followupCostUsd(approval.approvedMax)} USD</strong>.{" "}
      {geminiApi
        ? "Gemini API is skipped if its estimate exceeds this amount."
        : "A check is skipped if its estimate exceeds this amount."}{" "}
      Provider charges can vary.
    </p>
  );
}
