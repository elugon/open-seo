import { groupByProp } from "remeda";
import { ArrowUpRight } from "lucide-react";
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

function ExplanationLink({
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
      className={
        fromTab
          ? "inline-flex min-h-9 max-w-full flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          : "inline-flex flex-wrap items-center gap-1 whitespace-normal text-xs text-primary underline-offset-4 hover:underline"
      }
      onClick={(event) => event.stopPropagation()}
      data-ph-mask
    >
      <EngineLabel engine={row.engine} />
      {status !== "completed" && (
        <span className="text-muted-foreground">
          {status.replaceAll("_", " ")}
        </span>
      )}
      <ArrowUpRight
        aria-hidden="true"
        className="size-3.5 text-muted-foreground"
      />
    </Link>
  );
}

export function ExplanationLinks({
  rows,
  projectId,
  surface,
  fromTab = false,
  promptAlreadyLinks = false,
}: {
  rows?: AiObservationRow[];
  projectId: string;
  surface?: DiagnosticApiEngine;
  fromTab?: boolean;
  promptAlreadyLinks?: boolean;
}) {
  if (!rows?.length) return null;
  if (promptAlreadyLinks) {
    const status = rows[0].followupStatus ?? "unavailable";
    return (
      <p className="mt-1 text-xs text-muted-foreground">
        AI explanation · {status.replaceAll("_", " ")}
      </p>
    );
  }
  return (
    <div
      className={
        fromTab
          ? "flex flex-wrap gap-2 xl:shrink-0"
          : "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
      }
    >
      {!fromTab && (
        <span>AI {rows.length === 1 ? "explanation" : "explanations"}</span>
      )}
      {rows.map((row) => (
        <ExplanationLink
          key={row.id}
          projectId={projectId}
          row={row}
          fromTab={fromTab}
          surface={surface}
        />
      ))}
    </div>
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
          Choose a provider to see how it explained its own answer. Web results
          are separate.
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
          {Object.entries(groupByProp(explanations, "promptId")).map(
            ([promptId, rows]) => (
              <li
                key={promptId}
                className="flex flex-col gap-3 p-4 xl:flex-row xl:items-center xl:justify-between"
              >
                <p
                  data-ph-mask
                  className="min-w-0 text-sm font-medium leading-relaxed [overflow-wrap:anywhere]"
                >
                  {rows[0].prompt}
                </p>
                <ExplanationLinks
                  rows={rows}
                  projectId={projectId}
                  fromTab
                  surface={surface === "web" ? undefined : surface}
                />
              </li>
            ),
          )}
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
