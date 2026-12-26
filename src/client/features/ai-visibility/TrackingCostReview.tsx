import { useId, useState } from "react";
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { FormDialog } from "@/client/components/FormDialog";
import { Checkbox } from "@/client/components/ui/checkbox";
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
  experiment,
}: {
  projectId: string;
  mode: "check" | "schedule";
  scheduleInterval: AiScheduleInterval;
  promptIds?: string[];
  experiment?: "openai_api";
}) =>
  queryOptions({
    queryKey: [
      ...aiVisibilityKey(projectId),
      "estimate",
      mode,
      scheduleInterval,
      promptIds,
      experiment,
    ],
    queryFn: () =>
      estimateAiVisibilityCost({
        data: {
          projectId,
          promptIds,
          experiment,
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
  activePromptIds,
  onClose,
  onStarted,
}: {
  projectId: string;
  tracker: AiTracker;
  mode: "check" | "schedule";
  promptIds?: string[];
  activePromptIds?: string[];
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
  const scheduling = mode === "schedule";
  const [includeExperiment, setIncludeExperiment] = useState(false);
  const experimentHelpId = useId();
  const selectedIds = promptIds ?? activePromptIds;
  const canExperiment =
    !scheduling && tracker.openaiApiEnabled && !!selectedIds?.length;
  const experiment: "openai_api" | undefined =
    canExperiment && includeExperiment ? "openai_api" : undefined;
  const selection = {
    promptIds: experiment ? selectedIds : promptIds,
    experiment,
  } as const;
  const estimate = useQuery({
    ...costEstimateQueryOptions({
      projectId,
      mode,
      scheduleInterval,
      ...selection,
    }),
    placeholderData: scheduling ? keepPreviousData : undefined,
  });
  const cost = estimate.data;
  const issue = cost && runQuoteIssue(cost, tracker, scheduling, !!experiment);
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
          experimentRevision: experiment ? cost.experimentRevision : undefined,
          ...selection,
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
              estimate.isError ||
              (cost.webReady ?? cost.followupsReady) === false ||
              !!issue
            }
            onClick={() => start.mutate()}
          >
            {start.isPending && <Loader2 className="size-4 animate-spin" />}
            {mode === "check"
              ? experiment
                ? "Run with experiment"
                : "Run now"
              : tracker.enabled
                ? "Save schedule"
                : "Start tracking"}
          </Button>
        </>
      }
    >
      {canExperiment && (
        <label className="flex items-start gap-3 text-sm">
          <Checkbox
            className="mt-0.5"
            aria-label="Include OpenAI API experiment"
            aria-describedby={experimentHelpId}
            checked={includeExperiment}
            disabled={start.isPending}
            onCheckedChange={(checked) => {
              start.reset();
              setIncludeExperiment(checked);
            }}
          />
          <span>
            <span className="block font-medium">
              Include OpenAI API experiment
            </span>
            <span id={experimentHelpId} className="text-muted-foreground">
              Collect fresh web answers and a separate two-turn conversation for{" "}
              {selectedIds.length === 1
                ? "this prompt"
                : `each of the ${selectedIds.length} active prompts`}
              . This applies to this run only.
            </span>
          </span>
        </label>
      )}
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
            <ReviewCostField
              cost={cost}
              tracker={tracker}
              scheduling={scheduling}
              experiment={!!experiment}
            />
            <FollowupCostDetails estimate={cost} manual={mode === "check"} />
            {issue && (
              <p role="alert" className="text-sm text-muted-foreground">
                {issue}
              </p>
            )}
            {start.error && <AiQueryError error={start.error} />}
          </>
        )
      )}
    </FormDialog>
  );
}

function runQuoteIssue(
  cost: AiCostEstimate,
  tracker: AiTracker,
  scheduling: boolean,
  experiment: boolean,
) {
  const api = cost.openaiApi;
  if (cost.geminiApi || (api && !experiment))
    return "This estimate includes an unrequested API. Refresh the page before continuing.";
  if (
    experiment &&
    (!cost.experimentRevision ||
      !api?.ready ||
      api.estimatedUsd == null ||
      api.estimatedUsd <= 0 ||
      api.approvalRequired !== false)
  )
    return "Review OpenAI API availability and your spending limit in Tracking settings, or uncheck the experiment to run web tracking only.";
  if (
    scheduling &&
    tracker.followupsEnabled &&
    cost.costUsd > (tracker.followupsMaxCostUsd ?? 0)
  )
    return "Review and approve the new cost in Tracking settings before scheduling this check.";
  return null;
}

function ReviewCostField({
  cost,
  tracker,
  scheduling,
  experiment,
}: {
  cost: AiCostEstimate;
  tracker: AiTracker;
  scheduling: boolean;
  experiment: boolean;
}) {
  const monthly = `about ${aiMoney(cost.monthlyCostUsd)} a month (${cost.checksPerMonth} ${cost.checksPerMonth === 1 ? "run" : "runs"})`;
  const plannedCostUsd = scheduling ? cost.costUsd : cost.runNowCostUsd;
  return (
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
        {cost.observations} {cost.observations === 1 ? "answer" : "answers"}
        {scheduling
          ? ` · web tracking only · ${monthly}`
          : experiment
            ? cost.openaiApi?.ready
              ? " · includes the selected experiment"
              : " · experiment price unavailable"
            : ` · web tracking only, ready in ${aiLiveRunDuration(cost.observations)}`}
      </FieldDescription>
      {scheduling &&
        tracker.followupsEnabled &&
        tracker.followupsMaxCostUsd != null && (
          <FieldDescription>
            The maximum estimated cost per check is{" "}
            {followupCostUsd(tracker.followupsMaxCostUsd)} USD.
          </FieldDescription>
        )}
      {!scheduling && experiment && (
        <FieldDescription>
          {tracker.enabled ? "Schedule unchanged." : "Schedule paused."} Web
          tracking for all active prompts would cost {monthly}
          {tracker.enabled ? "." : " if enabled."}
        </FieldDescription>
      )}
      {!scheduling && !experiment && tracker.nextCheckAt && (
        <FieldDescription>
          Your scheduled tracking doesn't change.
        </FieldDescription>
      )}
    </Field>
  );
}
