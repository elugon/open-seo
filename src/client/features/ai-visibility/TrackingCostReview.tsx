import { useState } from "react";
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { FormDialog } from "@/client/components/FormDialog";
import { Button } from "@/client/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@/client/components/ui/field";
import {
  estimateAiVisibilityCost,
  runAiVisibilityCheck,
  setAiVisibilitySchedule,
} from "@/serverFunctions/ai-visibility";
import {
  aiLiveRunDuration,
  type AiCostEstimate,
  type AiRun,
  type AiScheduleInterval,
  type AiTracker,
} from "@/shared/ai-visibility";
import { ScheduleField } from "@/client/features/rank-tracking/ScheduleField";
import { THREE_TIMES_MONTHLY } from "@/shared/ai-visibility-schedule";
import {
  localScheduleTimeFrom,
  randomScheduleDate,
  withBrowserTimeZone,
  type LocalScheduleTime,
} from "@/client/features/rank-tracking/scheduleTime";
import { AiLoading, AiQueryError, aiMoney, aiVisibilityKey } from "./shared";
import { FollowupCostDetails, followupCostUsd } from "./FollowupCostDetails";

function reviewScheduleTime(
  tracker: AiTracker,
  interval: AiScheduleInterval,
  selection: LocalScheduleTime,
  edited: boolean,
) {
  if (interval === THREE_TIMES_MONTHLY && tracker.nextCheckAt && !edited) {
    const savedSlot = new Date(tracker.nextCheckAt);
    const today = new Date();
    today.setUTCHours(savedSlot.getUTCHours(), savedSlot.getUTCMinutes(), 0, 0);
    return {
      displayedTime: localScheduleTimeFrom(today),
      scheduleTime: undefined,
    };
  }
  return {
    displayedTime: selection,
    scheduleTime:
      !tracker.enabled || edited || interval !== tracker.scheduleInterval
        ? withBrowserTimeZone(selection)
        : undefined,
  };
}

const costEstimateQueryOptions = ({
  projectId,
  mode,
  scheduleInterval,
  promptIds,
}: {
  projectId: string;
  mode: "check" | "schedule";
  scheduleInterval: AiScheduleInterval;
  promptIds?: string[];
}) =>
  queryOptions({
    queryKey: [
      ...aiVisibilityKey(projectId),
      "estimate",
      mode,
      scheduleInterval,
      promptIds,
    ],
    queryFn: () =>
      estimateAiVisibilityCost({
        data: {
          projectId,
          promptIds,
          scheduleInterval: mode === "schedule" ? scheduleInterval : undefined,
        },
      }),
    // Price the tracker as it is now each time the dialog opens, showing the
    // price the page preloaded while that runs.
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

/** Starts pricing a run before Run now is clicked, so the dialog opens on a price. */
export function prefetchRunNowCost(
  queryClient: QueryClient,
  projectId: string,
  tracker: AiTracker,
  promptIds?: string[],
) {
  void queryClient.prefetchQuery(
    costEstimateQueryOptions({
      projectId,
      mode: "check",
      scheduleInterval: tracker.scheduleInterval,
      promptIds,
    }),
  );
}

export function TrackingCostReview({
  projectId,
  tracker,
  mode,
  promptIds,
  onClose,
  onStarted,
}: {
  projectId: string;
  tracker: AiTracker;
  mode: "check" | "schedule";
  promptIds?: string[];
  onClose: () => void;
  onStarted: (run: AiRun | null) => void;
}) {
  const [scheduleInterval, setScheduleInterval] = useState<AiScheduleInterval>(
    tracker.scheduleInterval,
  );
  // Shown and edited in the browser's timezone; the server converts it to UTC.
  const [scheduleTime, setScheduleTime] = useState(() =>
    localScheduleTimeFrom(
      tracker.enabled && tracker.nextCheckAt
        ? new Date(tracker.nextCheckAt)
        : randomScheduleDate(),
    ),
  );
  const [scheduleTimeEdited, setScheduleTimeEdited] = useState(false);
  const schedule = reviewScheduleTime(
    tracker,
    scheduleInterval,
    scheduleTime,
    scheduleTimeEdited,
  );
  const estimate = useQuery({
    ...costEstimateQueryOptions({
      projectId,
      mode,
      scheduleInterval,
      promptIds,
    }),
    placeholderData: keepPreviousData,
  });
  const scheduling = mode === "schedule";
  const cost = estimate.data;
  const { overScheduledCap, pilotBlocked, plannedCostUsd, legacyReady } =
    reviewCostDecision(cost, tracker, mode);
  const start = useMutation({
    mutationFn: async () => {
      if (!cost) throw new Error("Review the estimate before starting.");
      if (mode === "schedule") {
        const result = await setAiVisibilitySchedule({
          data: {
            projectId,
            enabled: true,
            scheduleInterval,
            scheduleTime: schedule.scheduleTime,
          },
        });
        return result.run;
      }
      return runAiVisibilityCheck({
        data: {
          projectId,
          maxCostUsd: cost.runNowCostUsd,
          promptIds,
        },
      });
    },
    onSuccess: onStarted,
  });

  return (
    <FormDialog
      title={
        mode === "check"
          ? "Run now"
          : tracker.enabled
            ? "Change tracking schedule"
            : "Schedule tracking"
      }
      onClose={() => {
        if (!start.isPending) onClose();
      }}
      actions={
        <>
          <Button variant="ghost" disabled={start.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              !cost ||
              // Approve only the current price, not the preloaded one
              // still being refreshed.
              estimate.isFetching ||
              start.isPending ||
              cost.observations === 0 ||
              legacyReady === false ||
              overScheduledCap ||
              (mode === "check" && pilotBlocked)
            }
            onClick={() => start.mutate()}
          >
            {start.isPending && <Loader2 className="size-4 animate-spin" />}
            {mode === "check"
              ? "Run now"
              : tracker.enabled
                ? "Save schedule"
                : "Start tracking"}
          </Button>
        </>
      }
    >
      {estimate.isPending ? (
        <AiLoading />
      ) : estimate.isError ? (
        <AiQueryError
          error={estimate.error}
          retry={() => {
            void estimate.refetch();
          }}
        />
      ) : (
        cost && (
          <>
            {mode === "schedule" && (
              <ScheduleField
                kind="ai"
                schedule={scheduleInterval}
                onScheduleChange={setScheduleInterval}
                scheduleTime={schedule.displayedTime}
                onScheduleTimeChange={(time) => {
                  setScheduleTime(time);
                  setScheduleTimeEdited(true);
                }}
              />
            )}
            <Field>
              <FieldLabel>
                {scheduling ? "Estimated cost per run" : "Estimated cost"}
              </FieldLabel>
              <span className="text-2xl font-semibold tabular-nums">
                {cost.followupCount || cost.geminiApi || cost.openaiApi
                  ? followupCostUsd(plannedCostUsd)
                  : aiMoney(plannedCostUsd)}
              </span>
              <FieldDescription>
                {/* No per-answer price: engines cost different amounts. */}
                {scheduling && pilotBlocked
                  ? "Estimate for the series ready for scheduled tracking."
                  : `${cost.observations} ${cost.observations === 1 ? "answer" : "answers"}${scheduling ? ` · about ${aiMoney(pilotBlocked ? plannedCostUsd * cost.checksPerMonth : cost.monthlyCostUsd)} a month (${cost.checksPerMonth} ${cost.checksPerMonth === 1 ? "run" : "runs"})` : cost.followupCount ? "" : ` · live answers, ready in ${aiLiveRunDuration(cost.observations)}`}`}
              </FieldDescription>
              {scheduling &&
                tracker.followupsEnabled &&
                tracker.followupsMaxCostUsd != null && (
                  <FieldDescription>
                    The maximum estimated cost per check is{" "}
                    {followupCostUsd(tracker.followupsMaxCostUsd)} USD.
                  </FieldDescription>
                )}
              {/* Pausing keeps the next check, so only a tracker never scheduled has none. */}
              {!scheduling && tracker.nextCheckAt && (
                <FieldDescription>
                  Your scheduled tracking doesn't change.
                </FieldDescription>
              )}
            </Field>
            <FollowupCostDetails estimate={cost} manual={mode === "check"} />
            {pilotBlocked && (
              <p className="text-sm text-muted-foreground">
                {mode === "schedule"
                  ? "Scheduled runs skip API series that are unavailable or exceed their approved cost. Eligible series and web tracking can still run."
                  : "Review API availability and approved costs in Tracking settings before starting this check."}
              </p>
            )}
            {overScheduledCap && legacyReady !== false && (
              <p className="text-sm text-muted-foreground">
                Review and approve the new cost in Tracking settings before
                scheduling this check.
              </p>
            )}
            {start.error && <AiQueryError error={start.error} />}
          </>
        )
      )}
    </FormDialog>
  );
}

function reviewCostDecision(
  cost: AiCostEstimate | undefined,
  tracker: AiTracker,
  mode: "check" | "schedule",
) {
  // Run now collects live answers; scheduled runs use the cheaper queue.
  const pilot = cost?.geminiApi ?? cost?.openaiApi;
  const overScheduledCap =
    mode === "schedule" &&
    Boolean(tracker.followupsEnabled) &&
    (pilot?.legacyScheduledUsd ?? cost?.costUsd ?? 0) >
      (tracker.followupsMaxCostUsd ?? 0);
  const apiQuotes = [
    {
      enabled: tracker.geminiApiEnabled,
      quote: cost?.geminiApi,
      max: tracker.geminiApiMaxCostUsd,
    },
    {
      enabled: tracker.openaiApiEnabled,
      quote: cost?.openaiApi,
      max: tracker.openaiApiMaxCostUsd,
    },
  ].filter(({ enabled }) => enabled);
  const pilotBlocked = apiQuotes.some(
    ({ quote, max }) =>
      !quote?.ready ||
      quote.estimatedUsd == null ||
      quote.estimatedUsd > (max ?? 0),
  );
  const excludedUsd = apiQuotes.reduce(
    (sum, { quote, max }) =>
      quote?.estimatedUsd != null &&
      (!quote.ready || quote.estimatedUsd > (max ?? 0))
        ? sum + quote.estimatedUsd
        : sum,
    0,
  );
  const plannedCostUsd =
    mode === "check"
      ? (cost?.runNowCostUsd ?? 0)
      : Math.max(0, (cost?.costUsd ?? 0) - excludedUsd);
  const legacyReady =
    cost?.webReady ?? pilot?.legacyReady ?? cost?.followupsReady;
  return { overScheduledCap, pilotBlocked, plannedCostUsd, legacyReady };
}
