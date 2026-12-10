import { Progress } from "@/client/components/ui/progress";
import { Spinner } from "@/client/components/ui/spinner";
import {
  AI_ENGINE_LABELS,
  type AiRun,
  type AiTrackerState,
} from "@/shared/ai-visibility";
import { followupCostUsd, followupProviderLabel } from "./FollowupCostDetails";
import { ApiRunProgress, aiDate } from "./shared";

/** Progress while a run collects; otherwise when results last updated. */
export function RunStatusLine({
  run,
  tracker,
}: {
  run: AiRun | null;
  tracker: AiTrackerState["tracker"];
}) {
  const pending = run?.status === "running" || run?.status === "queued";
  const followups = run?.followups;
  const showStatus = Boolean(run || tracker?.enabled);
  return (
    <div className={showStatus ? "flex flex-col gap-1.5" : "sr-only"}>
      {run && pending ? (
        <>
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            Collecting {run.completed + run.failed} of {run.expected} answers…
          </p>
          <Progress
            value={run.completed + run.failed}
            max={run.expected || 1}
          />
        </>
      ) : showStatus ? (
        <p className="text-xs text-muted-foreground">
          {[
            run && `Updated ${aiDate(run.completedAt ?? run.createdAt)}`,
            tracker?.enabled && `Next run ${aiDate(tracker.nextCheckAt)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      <p
        aria-live="polite"
        aria-atomic="true"
        className="text-xs text-muted-foreground empty:sr-only"
      >
        {!!followups?.expected && (
          <>
            AI explanations · {followups.completed} of {followups.expected}{" "}
            collected
            {followups.pending > 0 && ` · ${followups.pending} pending`}
            {followups.failed > 0 && ` · ${followups.failed} failed`}
            {followups.unavailable > 0 &&
              ` · ${followups.unavailable} unavailable`}
            {followups.unconfirmed > 0 &&
              ` · ${followups.unconfirmed} unconfirmed`}
          </>
        )}
      </p>
      <p
        aria-live="polite"
        aria-atomic="true"
        className="text-xs text-muted-foreground empty:sr-only"
      >
        {run?.web && (run.geminiApi || run.openaiApi) && (
          <span>
            Web tracking · {run.web.completed} of {run.web.expected}{" "}
            answers{" "}
          </span>
        )}
        {run?.geminiApi && (
          <ApiRunProgress engine="gemini_api" progress={run.geminiApi} />
        )}
        {run?.openaiApi && (
          <ApiRunProgress engine="openai_api" progress={run.openaiApi} />
        )}
      </p>
      {!!run?.usage?.length && (
        <details className="text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer font-medium">
            Provider usage
          </summary>
          <ul className="mt-1 space-y-1">
            {run.usage.map((usage) => (
              <li key={`${usage.provider}:${usage.unit}`}>
                <strong>{followupProviderLabel(usage.provider)}</strong> ·{" "}
                {usage.confirmedUnits} of {usage.estimatedUnits} estimated{" "}
                {usage.unit} confirmed
                {usage.unknownOperations > 0 &&
                  ` · ${usage.unknownOperations} unconfirmed operations`}
                {usage.confirmedChargeUsd != null
                  ? ` · ${followupCostUsd(usage.confirmedChargeUsd)} confirmed charge`
                  : usage.confirmedSubtotalUsd != null
                    ? ` · ${followupCostUsd(usage.confirmedSubtotalUsd)} confirmed subtotal, total unconfirmed`
                    : usage.provider === "openrouter" &&
                      (usage.unknownOperations > 0
                        ? " · Charge pending"
                        : usage.confirmedUnits > 0 && " · Charge unavailable")}
                {usage.equivalentUsd != null &&
                  ` · ${followupCostUsd(usage.equivalentUsd)} USD equivalent`}
                {usage.provider === "openrouter" &&
                  usage.estimatedUnits > 0 &&
                  usage.estimatedUsd != null &&
                  ` · ${followupCostUsd(usage.estimatedUsd)} budget estimate`}
              </li>
            ))}
            {run.usageByEngine?.map((usage) => (
              <li key={usage.engine}>
                <strong>{AI_ENGINE_LABELS[usage.engine]}</strong> ·{" "}
                {followupCostUsd(usage.estimatedUsd)} budget estimate ·{" "}
                {usage.confirmedChargeUsd == null
                  ? `${followupCostUsd(usage.confirmedSubtotalUsd)} confirmed subtotal, total pending`
                  : `${followupCostUsd(usage.confirmedChargeUsd)} confirmed charge`}
                <ul className="ml-3">
                  {usage.turns.map((turn) => (
                    <li key={turn.step}>
                      {turn.step === 1 ? "Initial turn" : "Explanation"} ·{" "}
                      {turn.confirmedUnits} confirmed ·{" "}
                      {turn.confirmedChargeUsd == null
                        ? `${followupCostUsd(turn.confirmedSubtotalUsd)} confirmed subtotal, total pending`
                        : followupCostUsd(turn.confirmedChargeUsd)}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
