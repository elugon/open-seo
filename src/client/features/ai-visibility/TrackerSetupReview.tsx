import { Loader2 } from "lucide-react";
import { Button } from "@/client/components/ui/button";
import { DialogFooter } from "@/client/components/ui/dialog";
import {
  aiMarketLabel,
  type AiCostEstimate,
  type AiTracker,
} from "@/shared/ai-visibility";
import {
  TrackerCapReview,
  FollowupCostDetails,
  reviewTrackerCost,
  followupCostUsd,
} from "./FollowupCostDetails";
import { EngineLabel } from "./EngineLabel";
import type { AiTrackerPatch } from "@/types/schemas/ai-visibility";
import { AiQueryError, aiMoney } from "./shared";

export type TrackerSetupReviewData = {
  patch: AiTrackerPatch;
  estimate: AiCostEstimate;
};

export function TrackerSetupReview({
  review,
  tracker,
  pending,
  error,
  canSchedule,
  scheduling,
  onBack,
  onSave,
  onSaveAndSchedule,
}: {
  review: TrackerSetupReviewData;
  tracker: AiTracker | null;
  pending: boolean;
  error: unknown;
  canSchedule: boolean;
  scheduling: boolean;
  onBack: () => void;
  onSave: (patch: AiTrackerPatch) => void;
  onSaveAndSchedule: (patch: AiTrackerPatch) => void;
}) {
  const creating = !tracker;
  const enabled = Boolean(tracker?.enabled);
  const paused = !enabled && !creating;
  const approval = reviewTrackerCost(review.estimate, tracker, review.patch);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Review your changes before saving.{" "}
        {enabled
          ? "Your schedule collects web answers only."
          : creating
            ? "Tracking runs weekly. The first check is a week from now; use Run now for results sooner."
            : "Track weekly to collect fresh answers once a week. A tracker that has never run on a schedule also runs its first check now."}
      </p>
      <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 text-sm border-border">
        <TrackingSwitchReview patch={review.patch} />
        {review.patch.engines && (
          <div>
            <dt className="text-muted-foreground">Web engines</dt>
            <dd className="mt-1">
              {review.patch.engines.map((engine) => (
                <EngineLabel key={engine} engine={engine} />
              ))}
            </dd>
          </div>
        )}
        {review.patch.prompts !== undefined && (
          <div>
            <dt className="text-muted-foreground">New prompts</dt>
            <dd className="mt-1">{review.patch.prompts?.length ?? 0}</dd>
          </div>
        )}
        {review.patch.prompts?.[0]?.topic && (
          <div>
            <dt className="text-muted-foreground">Topic</dt>
            <dd className="mt-1">{review.patch.prompts[0].topic}</dd>
          </div>
        )}
        {review.patch.locationCode && review.patch.languageCode && (
          <div>
            <dt className="text-muted-foreground">Market</dt>
            <dd className="mt-1">
              {aiMarketLabel({
                locationCode: review.patch.locationCode,
                languageCode: review.patch.languageCode,
              })}
            </dd>
          </div>
        )}
      </dl>
      {!!review.patch.prompts?.length && (
        <div
          className="max-h-56 space-y-2 overflow-y-auto rounded-lg border p-4 border-border"
          data-ph-mask
        >
          <h3 className="text-sm font-semibold">Prompts to add</h3>
          {review.patch.prompts.map((prompt) => (
            <p
              key={prompt.text}
              className="whitespace-pre-wrap text-[0.8125rem] leading-relaxed"
            >
              {prompt.text}
            </p>
          ))}
        </div>
      )}
      <div className="space-y-1 rounded-lg bg-muted/60 p-4 text-sm">
        <p>
          Each scheduled check collects{" "}
          <strong>{review.estimate.observations}</strong>{" "}
          {review.estimate.observations === 1 ? "answer" : "answers"} for{" "}
          <strong>
            {review.estimate.followupCount ||
            review.estimate.geminiApi ||
            review.estimate.openaiApi
              ? followupCostUsd(review.estimate.costUsd)
              : aiMoney(review.estimate.costUsd)}
          </strong>
        </p>
        <p>
          <strong>{aiMoney(review.estimate.monthlyCostUsd)}</strong> estimated
          per month if it runs {review.estimate.scheduleInterval}.
        </p>
      </div>
      <FollowupCostDetails estimate={review.estimate} />
      <TrackerCapReview approval={approval} />
      {!!error && <AiQueryError error={error} />}
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={onBack}
        >
          Back to editing
        </Button>
        <Button
          type="button"
          variant={paused ? "secondary" : "default"}
          disabled={pending || approval.blocked}
          onClick={() => onSave(approval.patch)}
        >
          {pending && !scheduling && (
            <Loader2 className="size-4 animate-spin" />
          )}
          {creating
            ? "Save and track weekly"
            : approval.needsApproval
              ? "Approve cost and save"
              : enabled
                ? "Save reviewed changes"
                : "Save as paused"}
        </Button>
        {paused && (
          <Button
            type="button"
            disabled={
              pending ||
              approval.blocked ||
              !canSchedule ||
              review.estimate.observations === 0
            }
            onClick={() => onSaveAndSchedule(approval.patch)}
          >
            {pending && scheduling && (
              <Loader2 className="size-4 animate-spin" />
            )}
            {approval.needsApproval
              ? "Approve and track weekly"
              : "Save and track weekly"}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}

function TrackingSwitchReview({ patch }: { patch: AiTrackerPatch }) {
  const values = [
    { label: "Legacy web follow-ups", enabled: patch.followupsEnabled },
    { label: "Legacy Gemini API permission", enabled: patch.geminiApiEnabled },
    { label: "Manual OpenAI API experiments", enabled: patch.openaiApiEnabled },
  ];
  return values.map(({ label, enabled }) =>
    enabled === undefined ? null : (
      <div key={label}>
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="mt-1">{enabled ? "On" : "Off"}</dd>
      </div>
    ),
  );
}
