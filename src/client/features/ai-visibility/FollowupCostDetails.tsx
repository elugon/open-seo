import type { AiCostEstimate, AiTracker } from "@/shared/ai-visibility";
import {
  aiTrackerPatchSchema,
  type AiTrackerPatch,
} from "@/types/schemas/ai-visibility";
import { EngineLabel } from "./EngineLabel";

export function followupCostApproval(
  estimate: AiCostEstimate,
  tracker: AiTracker | null,
  patch: AiTrackerPatch,
) {
  const enabled = patch.followupsEnabled ?? tracker?.followupsEnabled ?? false;
  if (!enabled) return { blocked: false, approvedMax: undefined, error: null };

  if (estimate.followupsReady !== true)
    return { blocked: true, approvedMax: undefined, error: null };

  const currentMax = tracker?.followupsMaxCostUsd ?? 0;
  const approvedMax =
    estimate.costUsd > currentMax ? estimate.costUsd : undefined;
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

const providerLabels: Record<string, string> = {
  apify: "Apify",
  brightdata: "Bright Data",
  dataforseo: "DataForSEO",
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
  if (estimate.followupsReady === false) {
    return (
      <ul className="space-y-1 rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
        {estimate.warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    );
  }
  if (!estimate.followupCount || !estimate.providerBreakdown?.length)
    return null;

  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <h3 className="font-medium">Provider estimates</h3>
      <p className="text-muted-foreground">
        {estimate.followupCount}{" "}
        {estimate.followupCount === 1 ? "answer includes" : "answers include"} a
        follow-up asking the AI to explain its answer.
      </p>
      <ul className="divide-y divide-border">
        {estimate.providerBreakdown.map((line) => (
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

export function FollowupCapReview({
  approval,
}: {
  approval: ReturnType<typeof followupCostApproval>;
}) {
  if (approval.error)
    return <p className="text-sm text-muted-foreground">{approval.error}</p>;
  if (approval.blocked || approval.approvedMax === undefined) return null;

  return (
    <p className="rounded-lg bg-muted/60 p-3 text-sm">
      Saving sets the maximum estimated cost per scheduled check to{" "}
      <strong>{followupCostUsd(approval.approvedMax)} USD</strong>. A check is
      skipped if its estimate exceeds this amount. Provider charges can vary.
    </p>
  );
}
