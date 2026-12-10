import { groupByProp, sort } from "remeda";
import {
  aiAnswerCoverage,
  summarizeAiBrands,
} from "@/shared/ai-visibility-results";
import { aiEngineIsDiagnosticApi } from "@/shared/ai-visibility";
import type {
  AiAnswer,
  AiFollowup,
  AiResults,
  AiRun,
  AiSourceRow,
  AiSources,
  AiWebEvidenceKind,
  AiWebEvidenceItem,
} from "@/shared/ai-visibility";
import type {
  AiPageResultsInput,
  AiResultsInput,
  AiSourcesInput,
} from "@/types/schemas/ai-visibility";
import {
  AiVisibilityRepository as repo,
  type ObservationRow,
  type RunRow,
} from "../repositories/AiVisibilityRepository";
import type { ObservationWithPrompt } from "../repositories/AiVisibilityRepository";
import { markdownToText } from "../providers/dataforseoEvidence";
import { AiVisibilityError } from "./aiVisibilityErrors";
import {
  loadWebEvidencePage,
  webEvidenceView,
} from "./aiVisibilityWebEvidence";
import {
  aiObservationRows,
  type AiObservationEvidence,
} from "./aiVisibilityObservationView";
import { pageAiAnswer } from "./aiVisibilityAnswerPage";
import {
  getConversationDetails,
  addConversationProgress,
  runWithConversationCosts,
} from "./aiVisibilityConversationReads";
import {
  aiBrandNames,
  aiMentionSpans,
  ownedAiDomain,
} from "./aiVisibilityMatching";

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

async function loadAiResultSet(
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

function resultPage(
  result: Awaited<ReturnType<typeof loadAiResultSet>>["result"],
  input: AiResultsInput,
): AiResults {
  const offset = Number(input.cursor ?? 0);
  return {
    ...result,
    rows: result.rows.slice(offset, offset + input.limit),
    nextCursor:
      offset + input.limit < result.totalCount
        ? String(offset + input.limit)
        : null,
  };
}

export async function loadAiResults(input: AiResultsInput): Promise<AiResults> {
  const { result } = await loadAiResultSet(input);
  const page = resultPage(result, input);
  return { ...page, ...(await addConversationProgress(page.run, page.rows)) };
}

/**
 * App reads: up to limit rows of the bounded set in one call, with history
 * metadata. The MCP results contract remains paged.
 */
export async function loadAiPageResults(input: AiPageResultsInput) {
  const { result, runs } = await loadAiResultSet(input);
  return {
    ...result,
    ...(await addConversationProgress(
      result.run,
      result.rows.slice(0, input.limit),
    )),
    historyRuns: input.includeHistory
      ? runs.map(({ id, createdAt, trigger }) => ({ id, createdAt, trigger }))
      : [],
  };
}

export async function loadAiAnswer(
  input: {
    projectId: string;
    observationId: string;
    cursor?: string | null;
    evidence?: AiWebEvidenceKind;
  },
  { full = false, maxPageChars = Infinity } = {},
): Promise<AiAnswer> {
  const observation = await repo.getObservation(input.observationId);
  const run = observation
    ? await repo.getRun(input.projectId, observation.runId)
    : null;
  if (!observation || !run)
    throw new AiVisibilityError(
      "ANSWER_NOT_FOUND",
      "This answer is not available in the selected project.",
    );
  const ids = [observation.id];
  if (input.evidence)
    return loadWebEvidencePage(
      observation,
      run,
      input.evidence,
      input.cursor,
      maxPageChars,
    );
  const [evidence, followups] = await Promise.all([
    repo.getEvidence(ids),
    getConversationDetails(ids),
  ]);
  const answer = answerView(
    observation,
    run,
    evidence,
    followups.get(observation.id),
  );
  return full ? answer : pageAiAnswer(answer, input.cursor, maxPageChars);
}

/** Every answer of one run in full, from a single result-set read. */
export async function loadAiFullAnswers(input: AiResultsInput) {
  const { result, run, observations, evidence } = await loadAiResultSet(input, {
    includeDiagnosticApi: true,
  });
  const sources = groupByProp(evidence.sources, "observationId");
  const matches = groupByProp(evidence.matches, "observationId");
  // Rows carry the competitor-gap filter; observations do not.
  const rowIds = new Set(result.rows.map((row) => row.id));
  const exportedObservations = observations.filter((o) => rowIds.has(o.id));
  const observationIds = exportedObservations.map(({ id }) => id);
  const [followups, runWithCosts, webEvidence] = await Promise.all([
    getConversationDetails(observationIds),
    runWithConversationCosts(result.run),
    repo.getWebEvidence(observationIds),
  ]);
  const webByObservation = groupByProp(webEvidence, "observationId");
  const answers = run
    ? exportedObservations.map((observation) =>
        answerView(
          observation,
          run,
          {
            sources: sources[observation.id] ?? [],
            matches: matches[observation.id] ?? [],
          },
          followups.get(observation.id),
          webByObservation[observation.id] ?? [],
        ),
      )
    : [];
  return { result: { ...result, run: runWithCosts }, answers };
}

function answerView(
  observation: ObservationWithPrompt,
  run: RunRow,
  evidence: AiObservationEvidence,
  followup?: AiFollowup,
  webItems?: (AiWebEvidenceItem & { kind: AiWebEvidenceKind })[],
): AiAnswer {
  const row = aiObservationRows([observation], evidence)[0];
  if (followup) row.followupStatus = followup.status;
  const markdown = observation.answerMarkdown;
  const answerText = markdown ? markdownToText(markdown) : null;
  return {
    observation: row,
    answerText,
    answerMarkdown: markdown,
    ...(followup && { followup }),
    ...(!followup &&
      observation.engine === "google_ai_mode" && {
        followupUnavailableReason:
          "A follow-up is unavailable for this Google AI Mode capture.",
      }),
    ...(observation.engine === "chatgpt" &&
      !observation.methodology && {
        webEvidence: webEvidenceView(observation, webItems),
      }),
    nextCursor: null,
    sources: evidence.sources.map(({ url, domain, title, position }) => ({
      url,
      domain,
      title,
      position,
    })),
    // Highlights are worked out for the open answer, not stored.
    mentions: answerText
      ? row.brands
          .filter((b) => b.mentioned)
          .map((b) => ({
            domain: b.domain,
            spans: aiMentionSpans(answerText, aiBrandNames(b)),
          }))
      : [],
    requestedLocationCode: run.locationCode,
    requestedLanguageCode: run.languageCode,
    truncated: false,
  };
}

export async function loadAiSources(input: AiSourcesInput): Promise<AiSources> {
  // Pagination belongs to the source aggregation, never the underlying answers.
  const { result: first, evidence } = await loadAiResultSet(input);
  const groups = new Map<
    string,
    {
      row: AiSourceRow;
      answers: Set<string>;
      prompts: Set<string>;
      engines: Map<AiSourceRow["engines"][number]["engine"], Set<string>>;
    }
  >();
  const observed = new Map(first.rows.map((r) => [r.id, r]));
  for (const source of evidence.sources) {
    const answer = observed.get(source.observationId);
    if (answer?.answerStatus !== "answered") continue;
    const own = answer.brands.find((b) => b.own);
    const ownership =
      own && ownedAiDomain(source.domain, own.domain)
        ? "own"
        : answer.brands.some(
              (b) => !b.own && ownedAiDomain(source.domain, b.domain),
            )
          ? "competitor"
          : "other";
    if (input.ownership !== "all" && input.ownership !== ownership) continue;
    const key = input.groupBy === "domain" ? source.domain : source.url;
    const group = groups.get(key) ?? {
      row: {
        key,
        url: input.groupBy === "url" ? source.url : null,
        domain: source.domain,
        title: input.groupBy === "url" ? source.title : null,
        ownership,
        answerCount: 0,
        promptCount: 0,
        promptIds: [],
        engines: [],
        observationIds: [],
        truncated: false,
      },
      answers: new Set<string>(),
      prompts: new Set<string>(),
      engines: new Map<AiSourceRow["engines"][number]["engine"], Set<string>>(),
    };
    group.answers.add(answer.id);
    group.prompts.add(answer.promptId);
    const engineAnswers = group.engines.get(answer.engine) ?? new Set<string>();
    engineAnswers.add(answer.id);
    group.engines.set(answer.engine, engineAnswers);
    groups.set(key, group);
  }
  const rows = sort(
    [...groups.values()].map((g) => ({
      ...g.row,
      answerCount: g.answers.size,
      promptCount: g.prompts.size,
      promptIds: [...g.prompts],
      engines: [...g.engines].map(([engine, answers]) => ({
        engine,
        answerCount: answers.size,
      })),
      observationIds: [...g.answers].slice(0, 20),
      truncated: g.answers.size > 20,
    })),
    (a, b) => b.answerCount - a.answerCount || a.key.localeCompare(b.key),
  );
  const offset = Number(input.cursor ?? 0);
  return {
    runId: first.runId,
    rows: rows.slice(offset, offset + input.limit),
    totalCount: rows.length,
    nextCursor:
      offset + input.limit < rows.length ? String(offset + input.limit) : null,
    coverage: first.coverage,
    appliedFilters: { ...first.appliedFilters, ownership: input.ownership },
    groupBy: input.groupBy,
    truncated: first.truncated,
  };
}
