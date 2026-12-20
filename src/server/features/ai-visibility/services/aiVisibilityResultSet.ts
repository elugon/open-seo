import {
  aiAnswerCoverage,
  summarizeAiBrands,
} from "@/shared/ai-visibility-results";
import { aiEngineIsDiagnosticApi, type AiRun } from "@/shared/ai-visibility";
import type { AiResultsInput } from "@/types/schemas/ai-visibility";
import {
  AiVisibilityRepository as repo,
  type ObservationRow,
  type RunRow,
} from "../repositories/AiVisibilityRepository";
import { AiVisibilityError } from "./aiVisibilityErrors";
import { aiObservationRows } from "./aiVisibilityObservationView";
function runObservationCounts(observations: Pick<ObservationRow, "status">[]) {
  const completed = observations.filter((o) => o.status === "completed").length;
  const failed = observations.filter((o) => o.status === "failed").length;
  return {
    expected: observations.length,
    completed,
    failed,
    pending: observations.length - completed - failed,
  };
}

export function aiRunView(
  run: RunRow,
  observations: Pick<ObservationRow, "status" | "engine">[],
): AiRun {
  const web = observations.filter(
    ({ engine }) => !aiEngineIsDiagnosticApi(engine),
  );
  return {
    id: run.id,
    status: run.status,
    trigger: run.trigger,
    ...runObservationCounts(observations),
    web: runObservationCounts(web),
    createdAt: run.createdAt,
    completedAt: run.completedAt,
    // Manual and baseline runs collect live answers, which arrive within seconds.
    pollAfterSeconds: run.trigger === "scheduled" ? 20 : 5,
  };
}

export async function loadAiResultSet(
  rawInput: Omit<AiResultsInput, "cursor" | "limit">,
  { includeDiagnosticApi = false } = {},
) {
  const input = {
    ...rawInput,
    runId: rawInput.runId ?? undefined,
    topic: rawInput.topic ?? undefined,
    engines: rawInput.engines ?? undefined,
    promptId: rawInput.promptId ?? undefined,
  };
  if (input.includeHistory && !input.promptId)
    throw new AiVisibilityError(
      "PROMPT_REQUIRED",
      "Provide promptId when requesting answer history.",
    );
  const runs = await repo.listRuns(
    input.projectId,
    input.includeHistory ? 50 : 20,
  );
  let run = input.runId
    ? await repo.getRun(input.projectId, input.runId)
    : await repo.getLatestScheduledRun(input.projectId);
  if (input.runId && !run)
    throw new AiVisibilityError(
      "RUN_NOT_FOUND",
      "This run is not available in the selected project.",
    );
  if (input.includeHistory && !input.runId) run = runs[0] ?? null;
  const runIds =
    input.includeHistory && !input.runId
      ? runs.map((r) => r.id)
      : run
        ? [run.id]
        : [];
  const observations = await repo.getObservations(runIds, input.promptId);
  const scoped = observations.filter(
    (o) =>
      (!input.topic || o.topic === input.topic) &&
      (input.engines
        ? input.engines.includes(o.engine)
        : includeDiagnosticApi || !aiEngineIsDiagnosticApi(o.engine)) &&
      (input.branded === "all" ||
        (input.branded === "branded" ? o.branded : !o.branded)),
  );
  const evidence = await repo.getEvidence(scoped.map((o) => o.id));
  const rows = aiObservationRows(scoped, evidence);
  // A gap: a competitor appears where your brand is neither named nor cited.
  const filtered = input.competitorGap
    ? rows.filter((row) => {
        const own = row.brands.find((b) => b.own);
        return (
          !!own &&
          !own.mentioned &&
          !own.cited &&
          row.brands.some((b) => !b.own && (b.mentioned || b.cited))
        );
      })
    : rows;
  const result = {
    runId: run?.id ?? null,
    run: run
      ? aiRunView(
          run,
          observations.filter((o) => o.runId === run.id),
        )
      : null,
    rows: filtered,
    totalCount: filtered.length,
    summaries: summarizeAiBrands(filtered),
    coverage: aiAnswerCoverage(
      includeDiagnosticApi && !input.engines
        ? rows.filter((row) => !aiEngineIsDiagnosticApi(row.engine))
        : rows,
    ),
    appliedFilters: {
      topic: input.topic,
      engines: input.engines,
      competitorGap: input.competitorGap,
      branded: input.branded,
    },
    truncated: input.includeHistory && runs.length === 50,
  };
  return { result, runs, run, observations: scoped, evidence };
}
