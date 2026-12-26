import { hasApiSourceCapture } from "./aiVisibilitySourceCapture";
import { sha256Hex } from "@/server/lib/audit/ids";
import { groupByProp, sort } from "remeda";
import { loadAiResultSet } from "./aiVisibilityResultSet";
import type {
  AiAnswer,
  AiFollowup,
  AiResults,
  AiSourceRow,
  AiSources,
  AiWebEvidenceKind,
} from "@/shared/ai-visibility";
import type {
  AiPageResultsInput,
  AiResultsInput,
  AiSourcesInput,
} from "@/types/schemas/ai-visibility";
import {
  AiVisibilityRepository as repo,
  type RunRow,
} from "../repositories/AiVisibilityRepository";
import type { ObservationWithPrompt } from "../repositories/AiVisibilityRepository";
import { answerContent, GOOGLE_MODE_VERSION } from "../providers/answerContent";
import { googleModePresentation } from "../providers/googleModePresentation";
import { AiVisibilityError } from "./aiVisibilityErrors";
import {
  loadWebEvidencePage,
  evidenceItems,
  type StoredWebItem,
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

// A repair can move an answer (and every one of its sources) in or out
// of the gap filter. Ordinary unfiltered lists retain their numeric offsets.
async function resultPage<T extends { id: string } | { key: string }>(
  rows: T[],
  input: AiResultsInput,
) {
  const [offset, expected] = input.cursor?.split(".") ?? [];
  const start = Number(offset ?? 0);
  const end = start + input.limit;
  const revision = input.competitorGap
    ? await sha256Hex(
        JSON.stringify([
          input.projectId,
          input.runId,
          rows.map((row) => ("id" in row ? row.id : row.key)),
        ]),
      )
    : undefined;
  if (expected !== undefined && expected !== revision)
    throw new AiVisibilityError(
      "ANSWER_CURSOR_STALE",
      "Restart the filtered list with no cursor.",
    );
  return {
    rows: rows.slice(start, end),
    nextCursor:
      end < rows.length
        ? revision
          ? end + "." + revision
          : String(end)
        : null,
  };
}

export async function loadAiResults(input: AiResultsInput): Promise<AiResults> {
  const { result } = await loadAiResultSet(input);
  const page = { ...result, ...(await resultPage(result.rows, input)) };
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
  const [evidence, followups, webItems] = await Promise.all([
    repo.getEvidence(ids),
    getConversationDetails(ids),
    hasApiSourceCapture(observation) ? repo.getWebEvidence(ids) : undefined,
  ]);
  const answer = answerView(
    observation,
    run,
    evidence,
    followups.get(observation.id),
    webItems,
  );
  return full ? answer : pageAiAnswer(answer, input.cursor, maxPageChars);
}

/** Bound the *serialized* page, including source metadata. A single oversized
 * answer remains addressable through the individual paginated answer tool. */
export async function loadAiEvidenceBatch(
  input: AiResultsInput,
  budget: number,
) {
  if (!input.runId || input.includeHistory)
    throw new AiVisibilityError(
      "RUN_REQUIRED",
      "For includeAnswers, specify a single runId and omit includeHistory.",
    );
  const set = await loadAiResultSet(input);
  const { result } = set;
  const [offset, expected] = input.cursor?.split(".") ?? [];
  const start = Number(offset ?? 0);
  const candidates = result.rows.slice(start, start + input.limit);
  const { answers, result: withCosts } = await fullAnswersForRows(
    set,
    candidates,
  );
  const revision = await sha256Hex(
    JSON.stringify([
      input.projectId,
      input.runId,
      input.promptId,
      result.appliedFilters,
      withCosts.run?.status,
      withCosts.run?.followups,
      result.rows.map((row) => [row.id, row.status, row.collectedAt]),
      // Do not mix pre-fix and corrected Markdown across a batch cursor.
      set.observations.map((o) =>
        usesGooglePresentation(o)
          ? [o.processingVersion, "google-markdown-v1"]
          : o.processingVersion,
      ),
    ]),
  );
  if (input.cursor && (expected !== revision || start >= result.totalCount))
    throw new AiVisibilityError(
      "ANSWER_CURSOR_STALE",
      "Restart this run with the original filters and no cursor.",
    );
  const page = {
    ...withCosts,
    rows: [] as AiResults["rows"],
    answers: [] as AiAnswer[],
    deferredAnswerIds: [] as string[],
    nextCursor: null as string | null,
  };
  const encoder = new TextEncoder();
  const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
  // Reserve space for the offset and its revision.
  let remaining = budget - size(page) - 80;
  for (const answer of answers) {
    const row = answer.observation;
    const rowSize = size(row) + 1;
    const fullSize = rowSize + size(answer) + 1;
    if (fullSize > remaining) {
      if (page.rows.length) break;
      if (rowSize + size(row.id) + 1 > remaining)
        throw new AiVisibilityError(
          "ANSWER_PAGE_TOO_LARGE",
          "Narrow the filters or use export_ai_visibility_data.",
        );
      page.rows.push(row);
      page.deferredAnswerIds.push(row.id);
      break;
    }
    remaining -= fullSize;
    page.rows.push(row);
    page.answers.push(answer);
  }
  const end = start + page.rows.length;
  if (end < result.totalCount) page.nextCursor = `${end}.${revision}`;
  return page;
}

/** Every answer of one run in full, from a single result-set read. */
export async function loadAiFullAnswers(input: AiResultsInput) {
  const set = await loadAiResultSet(input, { includeDiagnosticApi: true });
  return fullAnswersForRows(set, set.result.rows);
}

async function fullAnswersForRows(
  {
    result,
    run,
    observations,
    evidence,
  }: Awaited<ReturnType<typeof loadAiResultSet>>,
  rows: AiResults["rows"],
) {
  const sources = groupByProp(evidence.sources, "observationId");
  const matches = groupByProp(evidence.matches, "observationId");
  // Rows carry the competitor-gap filter; observations do not.
  const rowIds = new Set(rows.map((row) => row.id));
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

function usesGooglePresentation(o: ObservationWithPrompt) {
  return (
    o.engine === "google_ai_mode" &&
    o.methodology === null &&
    (o.processingVersion === null ||
      o.processingVersion === GOOGLE_MODE_VERSION)
  );
}

function answerView(
  observation: ObservationWithPrompt,
  run: RunRow,
  evidence: AiObservationEvidence,
  followup?: AiFollowup,
  webItems?: StoredWebItem[],
): AiAnswer {
  const row = aiObservationRows([observation], evidence)[0];
  if (followup) row.followupStatus = followup.status;
  const apiPages = hasApiSourceCapture(observation) ? webItems : undefined;
  const google = usesGooglePresentation(observation);
  const { answerMarkdown, answerText } = answerContent(
    observation.answerMarkdown,
    google ? observation.processingVersion : null,
  );
  return {
    observation: row,
    answerText,
    answerMarkdown:
      google && answerMarkdown
        ? googleModePresentation(answerMarkdown)
        : answerMarkdown,
    ...(apiPages && {
      consultedSources: evidenceItems(apiPages, "search_results"),
    }),
    ...(followup && {
      followup:
        apiPages && followup.status === "completed"
          ? {
              ...followup,
              consultedSources: evidenceItems(
                apiPages,
                "followup_search_results",
              ),
            }
          : followup,
    }),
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
  return {
    runId: first.runId,
    ...(await resultPage(rows, input)),
    totalCount: rows.length,
    coverage: first.coverage,
    appliedFilters: { ...first.appliedFilters, ownership: input.ownership },
    groupBy: input.groupBy,
    truncated: first.truncated,
  };
}
