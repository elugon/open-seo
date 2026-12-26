import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { aiEngineSchema } from "@/types/schemas/ai-visibility";
import { getAiVisibilityResults } from "@/serverFunctions/ai-visibility";
import { Play } from "lucide-react";
import { BackLink, PageHeader } from "@/client/components/PageHeader";
import { SkeletonCard } from "@/client/components/SkeletonPresets";
import { Button } from "@/client/components/ui/button";
import { type AiRun } from "@/shared/ai-visibility";
import { PromptAnalysis } from "./PromptAnalysis";
import { prefetchRunNowCost, TrackingCostReview } from "./TrackingCostReview";
import {
  AiQueryError,
  isRunPending,
  AiRunStatus,
  aiPromptHistoryQueryOptions,
  aiVisibilityKey,
  useAiRunProgress,
  useAiVisibilityTracker,
} from "./shared";

export function PromptHistoryPage({
  projectId,
  promptId,
}: {
  projectId: string;
  promptId: string;
}) {
  const queryClient = useQueryClient();
  const trackerQuery = useAiVisibilityTracker(projectId);
  const [checking, setChecking] = useState(false);
  const [startedRun, setStartedRun] = useState<AiRun | null>(null);
  const progress = useAiRunProgress(projectId, startedRun);
  const history = useQuery(aiPromptHistoryQueryOptions(projectId, promptId));
  const search = useSearch({
    from: "/_app/p/$projectId/ai-visibility/prompts/$promptId",
  });
  const navigate = useNavigate({
    from: "/p/$projectId/ai-visibility/prompts/$promptId",
  });
  const { runId, engine, view, origin, originRunId, surface } = search;
  const needsRun =
    !!runId &&
    !!history.data &&
    !history.data.historyRuns.some((run) => run.id === runId);
  const exact = useQuery({
    queryKey: [
      ...aiVisibilityKey(projectId),
      "results",
      "prompt",
      promptId,
      runId,
    ],
    enabled: needsRun,
    queryFn: () =>
      getAiVisibilityResults({
        data: {
          projectId,
          promptId,
          runId,
          branded: "all",
          engines: aiEngineSchema.options,
        },
      }),
  });
  const selectedHistory =
    needsRun && exact.data?.run && history.data
      ? {
          ...history.data,
          historyRuns: [...history.data.historyRuns, exact.data.run],
          rows: [...history.data.rows, ...exact.data.rows],
        }
      : history.data;
  const state = trackerQuery.data;
  const prompt = state?.prompts.find((item) => item.id === promptId);
  const latestRun = history.data?.historyRuns.find((run) =>
    history.data?.rows.some((row) => row.runId === run.id),
  );
  const retainedPrompt = history.data?.rows.find(
    (row) => row.runId === latestRun?.id,
  )?.prompt;
  const busy = isRunPending(progress.run);
  const tracker = state?.tracker;
  // Price this prompt's Run now on load, so the dialog opens on a price.
  useEffect(() => {
    if (tracker)
      prefetchRunNowCost(queryClient, projectId, tracker, [promptId]);
  }, [queryClient, projectId, promptId, tracker]);
  return (
    <div className="space-y-4">
      <PageHeader
        backLink={
          <BackLink
            to="/p/$projectId/ai-visibility"
            params={{ projectId }}
            search={{ tab: origin, surface, runId: originRunId }}
          >
            {origin === "explanations"
              ? "All explanations"
              : "All tracked prompts"}
          </BackLink>
        }
        title={
          <span className="whitespace-pre-wrap" data-ph-mask>
            {prompt?.text ?? retainedPrompt ?? "Prompt analysis"}
          </span>
        }
        description={
          prompt ? `${prompt.topic} · Prompt analysis` : "Prompt analysis"
        }
        actions={
          state?.tracker &&
          prompt &&
          !prompt.archived &&
          !prompt.paused && (
            <Button
              disabled={!state.providerConfigured || busy}
              onClick={() => setChecking(true)}
            >
              <Play />
              Run now
            </Button>
          )
        }
      />
      {trackerQuery.error && (
        <AiQueryError
          error={trackerQuery.error}
          retry={() => {
            void trackerQuery.refetch();
          }}
        />
      )}
      {progress.run && <AiRunStatus run={progress.run} />}
      {progress.error && <AiQueryError error={progress.error} />}
      {history.isPending || (needsRun && exact.isPending) ? (
        <SkeletonCard />
      ) : needsRun && exact.isError ? (
        <AiQueryError error={exact.error} retry={() => void exact.refetch()} />
      ) : history.isError ? (
        <AiQueryError
          error={history.error}
          retry={() => {
            void history.refetch();
          }}
        />
      ) : (
        <PromptAnalysis
          key={`${promptId}:${startedRun?.id ?? ""}`}
          projectId={projectId}
          prompt={prompt}
          history={selectedHistory ?? history.data}
          engine={engine}
          runId={runId}
          explanation={view === "explanation"}
          onSelect={(row) =>
            void navigate({
              replace: true,
              resetScroll: false,
              search: {
                ...search,
                engine: row?.engine,
                runId: row?.runId,
                view: row?.followupStatus ? view : undefined,
              },
            })
          }
        />
      )}
      {checking && state?.tracker && (
        <TrackingCostReview
          key={[
            projectId,
            promptId,
            engine,
            runId,
            view,
            state.tracker.openaiApiEnabled,
            ...state.engines,
          ].join()}
          projectId={projectId}
          tracker={state.tracker}
          mode="check"
          promptIds={[promptId]}
          onClose={() => setChecking(false)}
          onStarted={(run) => {
            setChecking(false);
            setStartedRun(run);
            void navigate({
              replace: true,
              search: { surface, origin, originRunId },
            });
            void queryClient.invalidateQueries({
              queryKey: aiVisibilityKey(projectId),
            });
          }}
        />
      )}
    </div>
  );
}
