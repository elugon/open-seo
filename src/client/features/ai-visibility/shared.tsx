import { z } from "zod";
import {
  AI_ENGINE_LABELS,
  type DiagnosticApiEngine,
} from "@/shared/ai-visibility";
import { useEffect, useRef } from "react";
import { Link } from "@tanstack/react-router";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { QueryError } from "@/client/components/QueryState";
import { Spinner } from "@/client/components/Spinner";
import { Badge } from "@/client/components/ui/badge";
import { Button } from "@/client/components/ui/button";
import { Progress } from "@/client/components/ui/progress";
import {
  getAiResearchSetup,
  getAiVisibilityRun,
  getAiVisibilityTracker,
  getAiVisibilityTrend,
  getAiVisibilityResults,
  listAiResearchKeywords,
} from "@/serverFunctions/ai-visibility";
import type { AiRun, AiTrackerState } from "@/shared/ai-visibility";
import { aiEngineSchema } from "@/types/schemas/ai-visibility";

export const aiVisibilityKey = (projectId: string) => [
  "aiVisibility",
  projectId,
];

export const isRunPending = (run: AiRun | null | undefined) =>
  run?.status === "running" || run?.status === "queued";

export const aiTrackerQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: [...aiVisibilityKey(projectId), "tracker"],
    queryFn: async ({ client, queryKey }) => {
      const before = client.getQueryData<AiTrackerState>(queryKey);
      const state = await getAiVisibilityTracker({ data: { projectId } });
      // Answers, trend and sources read while a run was collecting are
      // incomplete, wherever they were read (a hover preload, another tab), so
      // the read that first sees the run finish refreshes them.
      const finished = state.recentRuns.some(
        (run) =>
          !isRunPending(run) &&
          before?.recentRuns.some(
            (prior) => prior.id === run.id && isRunPending(prior),
          ),
      );
      if (finished) {
        void client.invalidateQueries({
          queryKey: [...aiVisibilityKey(projectId), "results"],
        });
        void client.invalidateQueries({
          queryKey: [...aiVisibilityKey(projectId), "sources"],
        });
      }
      return state;
    },
    // Fresh enough that a page mounting right after its loader read it, or
    // after a hover preload, does not read it again.
    staleTime: 10_000,
  });

export const aiResearchSetupQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: [...aiVisibilityKey(projectId), "researchSetup"],
    queryFn: () => getAiResearchSetup({ data: { projectId } }),
    refetchInterval: (query) =>
      query.state.data?.status === "running" ? 3000 : false,
  });

export const aiResearchKeywordsQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: [...aiVisibilityKey(projectId), "researchKeywords"],
    queryFn: () => listAiResearchKeywords({ data: { projectId } }),
  });

type AiTrendDays = 7 | 28 | 90;

/** Long enough to show a trend on a weekly schedule. */
export const DEFAULT_AI_TREND_DAYS: AiTrendDays = 28;

export const trackingSurfaceSchema = aiEngineSchema
  .extract(["gemini_api", "openai_api"])
  .or(z.literal("web"));
export type AiTrackingSurface = z.infer<typeof trackingSurfaceSchema>;

export function aiTrackingSurfaces(
  run: AiRun | null,
  available: DiagnosticApiEngine[] = [],
) {
  const surfaces: { value: AiTrackingSurface; icon: null; label: string }[] = [
    { value: "web", icon: null, label: "Web tracking" },
  ];
  if (
    run?.geminiApi ||
    run?.explanationEngines?.includes("gemini_api") ||
    available.includes("gemini_api")
  )
    surfaces.push({ value: "gemini_api", icon: null, label: "Gemini API" });
  if (
    run?.openaiApi ||
    run?.explanationEngines?.includes("openai_api") ||
    available.includes("openai_api")
  )
    surfaces.push({ value: "openai_api", icon: null, label: "OpenAI API" });
  return surfaces;
}

export const aiTrendQueryOptions = (
  projectId: string,
  days: AiTrendDays,
  engine?: DiagnosticApiEngine,
) =>
  queryOptions({
    queryKey: [
      ...aiVisibilityKey(projectId),
      "results",
      "trend",
      days,
      engine ?? "web",
    ],
    queryFn: () =>
      getAiVisibilityTrend({
        data: { projectId, days, engines: engine ? [engine] : undefined },
      }),
  });

/** Every answer in a run, so each prompt can show its per-engine result. */
export const aiRunResultsQueryOptions = (
  projectId: string,
  runId: string | undefined,
) =>
  queryOptions({
    queryKey: [...aiVisibilityKey(projectId), "results", "all", runId],
    queryFn: async () => {
      const result = await getAiVisibilityResults({
        data: {
          projectId,
          runId,
          branded: "all",
          engines: aiEngineSchema.options,
        },
      });
      return result.rows;
    },
    enabled: Boolean(runId),
  });

export const aiPromptHistoryQueryOptions = (
  projectId: string,
  promptId: string,
) =>
  queryOptions({
    queryKey: [...aiVisibilityKey(projectId), "results", "history", promptId],
    // Read every answer of the latest 50 runs so engine ordering cannot hide
    // a newer execution from the selector.
    queryFn: () =>
      getAiVisibilityResults({
        data: {
          projectId,
          promptId,
          includeHistory: true,
          branded: "all",
          engines: aiEngineSchema.options,
        },
      }),
  });

export function useAiVisibilityTracker(projectId: string) {
  return useQuery(aiTrackerQueryOptions(projectId));
}

export function useAiRunProgress(projectId: string, initialRun: AiRun | null) {
  const queryClient = useQueryClient();
  const runId = initialRun?.id;
  const query = useQuery({
    queryKey: [...aiVisibilityKey(projectId), "run", runId],
    queryFn: () => getAiVisibilityRun({ data: { projectId, runId: runId! } }),
    enabled: Boolean(runId),
    // The tracker can supply a run summary; fetch the full run once before
    // treating a finished response as fresh.
    placeholderData: initialRun ?? undefined,
    staleTime: (current) => (isRunPending(current.state.data) ? 0 : Infinity),
    refetchInterval: (current) => {
      const run = current.state.data;
      return run && isRunPending(run)
        ? Math.max(4, run.pollAfterSeconds) * 1000
        : false;
    },
  });
  const run = query.data ?? initialRun;
  const previous = useRef(run);
  // Refresh what an unfinished run writes as its answers arrive. Once it
  // finishes, re-read the tracker, which sees the finish and refreshes the
  // answers itself. Polls that bring nothing new keep the same run object, and
  // a run that was already finished when the page opened changes nothing, so
  // neither reads anything again.
  useEffect(() => {
    const before = previous.current;
    previous.current = run;
    if (run === before || run?.id !== before?.id || !isRunPending(before))
      return;
    if (!isRunPending(run)) {
      void queryClient.invalidateQueries({
        queryKey: [...aiVisibilityKey(projectId), "tracker"],
      });
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: [...aiVisibilityKey(projectId), "results"],
    });
    void queryClient.invalidateQueries({
      queryKey: [...aiVisibilityKey(projectId), "sources"],
    });
  }, [projectId, queryClient, run]);
  return { run, error: query.error };
}

export function AiQueryError({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  return (
    <QueryError
      error={error}
      fallback="Could not load AI visibility. Please try again."
      onRetry={retry}
    />
  );
}

export function AiLoading() {
  return (
    <div className="flex justify-center py-12">
      <Spinner size="sm" label="Loading AI visibility…" />
    </div>
  );
}

export function AiMatchBadge({
  value,
  positive = "Mentioned",
}: {
  value: boolean;
  positive?: "Mentioned" | "Cited";
}) {
  return (
    <Badge variant={value ? "success" : "secondary"}>
      {value ? positive : positive === "Cited" ? "Not cited" : "Not mentioned"}
    </Badge>
  );
}

export function aiDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : date.toLocaleString();
}

export function aiRate(count: number, eligible: number) {
  return eligible ? `${Math.round((count / eligible) * 100)}%` : "—";
}

export function aiMoney(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: value > 0 && value < 1 ? 4 : 2,
  }).format(value);
}

export function AiRunStatus({ run }: { run: AiRun }) {
  const pending = isRunPending(run);
  return (
    <div
      className="space-y-2 rounded-lg border bg-card px-4 py-3 border-border"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2 font-medium">
          {pending && <Loader2 className="size-4 animate-spin" />}
          {run.trigger === "manual"
            ? "One-off run"
            : run.trigger === "baseline"
              ? "First scheduled run"
              : "Scheduled run"}
          <Badge variant="secondary">{run.status}</Badge>
        </span>
        <span className="text-xs text-muted-foreground">
          {aiDate(run.createdAt)}
        </span>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <span>
          {run.completed} of {run.expected} answers collected
        </span>
        {run.geminiApi && (
          <ApiRunProgress engine="gemini_api" progress={run.geminiApi} />
        )}
        {run.openaiApi && (
          <ApiRunProgress engine="openai_api" progress={run.openaiApi} />
        )}
        {run.pending > 0 && <span>{run.pending} pending</span>}
        {run.failed > 0 && (
          <span className="text-destructive">{run.failed} failed</span>
        )}
      </div>
      {pending && (
        <Progress value={run.completed + run.failed} max={run.expected || 1} />
      )}
    </div>
  );
}

export function ApiRunProgress({
  engine,
  progress,
}: {
  engine: DiagnosticApiEngine;
  progress: NonNullable<AiRun["geminiApi"]>;
}) {
  if (!progress.expected) return null;
  return (
    <span>
      {AI_ENGINE_LABELS[engine]} · {progress.completed} of {progress.expected}{" "}
      answers · {progress.verifiedExplanations}{" "}
      {progress.verifiedExplanations === 1 ? "explanation" : "explanations"}{" "}
      with verified model and provider
      {progress.pending > 0 && ` · ${progress.pending} pending`}
      {progress.failed > 0 && ` · ${progress.failed} unavailable or failed`}
    </span>
  );
}

/** The paid-plan gate's way out on AI pages: tracking needs only credits. */
export function PromptTrackingWithoutUpgradeButton({
  projectId,
}: {
  projectId: string;
}) {
  return (
    <Button
      size="lg"
      variant="outline"
      nativeButton={false}
      render={<Link to="/p/$projectId/ai-visibility" params={{ projectId }} />}
    >
      Use Prompt Tracking without upgrading
    </Button>
  );
}
