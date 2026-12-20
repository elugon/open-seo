import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/client/components/ui/select";
import {
  AI_ENGINE_LABELS,
  aiEngineIsDiagnosticApi,
  type AiObservationRow,
  type AiRun,
  type DiagnosticApiEngine,
} from "@/shared/ai-visibility";
import { EngineLabel } from "./EngineLabel";
import {
  aiDate,
  AiLoading,
  AiQueryError,
  aiRunResultsQueryOptions,
} from "./shared";

export const trackingRoute = "/_app/p/$projectId/ai-visibility/";

export function hasExplanation(row: AiObservationRow) {
  return aiEngineIsDiagnosticApi(row.engine) || Boolean(row.followupStatus);
}

export function explanationSearch(
  row: { engine: AiObservationRow["engine"]; runId: string | undefined },
  surface?: DiagnosticApiEngine,
) {
  return {
    engine: row.engine,
    runId: row.runId,
    view: "explanation" as const,
    surface,
  };
}

export function ExplanationLink({
  projectId,
  row,
  fromTab,
  surface,
}: {
  projectId: string;
  row: AiObservationRow;
  fromTab?: boolean;
  surface?: DiagnosticApiEngine;
}) {
  const status = row.followupStatus ?? "unavailable";
  const label =
    status === "completed"
      ? "AI explanation"
      : `AI explanation · ${status.replaceAll("_", " ")}`;
  return (
    <Link
      to="/p/$projectId/ai-visibility/prompts/$promptId"
      params={{ projectId, promptId: row.promptId }}
      search={{
        ...explanationSearch(row, surface),
        origin: fromTab ? "explanations" : undefined,
        originRunId: fromTab ? row.runId : undefined,
      }}
      aria-label={`${label} · ${AI_ENGINE_LABELS[row.engine]} · ${row.prompt}`}
      className="mt-2 flex w-fit flex-wrap whitespace-normal items-center gap-x-2 gap-y-1 text-xs text-primary underline-offset-4 hover:underline"
      onClick={(event) => event.stopPropagation()}
      data-ph-mask
    >
      <EngineLabel engine={row.engine} />
      <span>{label}</span>
      {row.collectedAt && (
        <span className="text-muted-foreground">{aiDate(row.collectedAt)}</span>
      )}
    </Link>
  );
}

export function ExplanationsTab({
  projectId,
  runs,
  currentRun,
}: {
  projectId: string;
  runs: AiRun[];
  currentRun: AiRun | null;
}) {
  const { runId: chosen, surface } = useSearch({ from: trackingRoute });
  const navigate = useNavigate({ from: "/p/$projectId/ai-visibility/" });
  const runId = chosen ?? currentRun?.id;
  const results = useQuery(aiRunResultsQueryOptions(projectId, runId));
  const explanations = results.data?.filter(hasExplanation);
  const items = runs.map((run) => ({
    value: run.id,
    label: `${aiDate(run.createdAt)} · ${run.trigger}`,
  }));
  if (runId && !items.some((item) => item.value === runId))
    items.unshift({
      value: runId,
      label: chosen ? "Linked run" : "Current run",
    });
  return (
    <section aria-label="API explanations" className="divide-y divide-border">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="max-w-prose text-sm text-muted-foreground">
          Each explanation refers to its own answer. API and web tracking use
          separate conversations.
        </p>
        {runId && (
          <Select
            items={items}
            value={runId}
            onValueChange={(value) => {
              if (value)
                void navigate({
                  search: (prev) => ({ ...prev, runId: value }),
                  resetScroll: false,
                });
            }}
          >
            <SelectTrigger aria-label="Explanation run" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {results.isLoading ? (
        <AiLoading />
      ) : results.isError ? (
        <AiQueryError
          error={results.error}
          retry={() => void results.refetch()}
        />
      ) : explanations?.length ? (
        <ul className="divide-y divide-border">
          {explanations.map((row) => (
            <li key={row.id} className="space-y-2 p-4">
              <p data-ph-mask className="break-words text-sm font-medium">
                {row.prompt}
              </p>
              <ExplanationLink
                projectId={projectId}
                row={row}
                fromTab
                surface={surface === "web" ? undefined : surface}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-6 text-sm text-muted-foreground">
          No explanations for this run. Check another run or review Tracking
          settings.
        </p>
      )}
    </section>
  );
}
