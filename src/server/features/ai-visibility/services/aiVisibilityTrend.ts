import { groupByProp } from "remeda";
import { hasApiSourceCapture } from "./aiVisibilitySourceCapture";
import { aiEngineIsDiagnosticApi } from "@/shared/ai-visibility";
import type {
  AiEngine,
  DiagnosticApiEngine,
  AiTrend,
  AiTrendComparison,
  AiTrendCoverage,
  AiTrendMetric,
} from "@/shared/ai-visibility";
import {
  aiEngineSchema,
  type AiTrendInput,
} from "@/types/schemas/ai-visibility";
import {
  getTrendObservations,
  listTrendRuns,
} from "../repositories/aiVisibilityTrendRepository";

/** Below this share of planned answers collected in either period, hide the change. */
const MIN_COVERAGE = 0.9;
const DAY_MS = 86_400_000;

type TrendRow = Awaited<ReturnType<typeof getTrendObservations>>[number];
const measures = ["mentioned", "cited"] as const;
type Measure = (typeof measures)[number];
type KeyedRow = Record<Measure, string> & { row: TrendRow };
type Tally = { answers: number; hits: number };
type Cells = Map<string, Tally & { engine: AiEngine }>;

function emptyPeriod() {
  return {
    mentioned: new Map() as Cells,
    cited: new Map() as Cells,
    coverage: emptyCoverage(),
  };
}

function answered(row: TrendRow) {
  return row.status === "completed" && row.hasAnswer === 1;
}

function emptyCoverage(): AiTrendCoverage {
  return { runs: 0, expected: 0, answered: 0, noAnswer: 0, failed: 0 };
}

function addCoverage(coverage: AiTrendCoverage, rows: TrendRow[]) {
  coverage.runs++;
  for (const row of rows) {
    coverage.expected++;
    if (answered(row)) coverage.answered++;
    else if (row.status === "completed") coverage.noAnswer++;
    else coverage.failed++;
  }
}

function addAnswer(tally: Tally, row: TrendRow, measure: Measure) {
  if (!answered(row)) return;
  tally.answers++;
  if (row[measure]) tally.hits++;
}

function rate({ hits, answers }: Tally) {
  return answers ? (hits / answers) * 100 : null;
}

/**
 * A cell is one prompt, engine, collection market, own-brand identity and
 * collection method. Changing any of them starts a new cell.
 */
function keyedRow(
  row: TrendRow,
  run: { locationCode: number; languageCode: string },
): KeyedRow {
  const key = [
    row.promptId,
    row.engine,
    run.locationCode,
    run.languageCode,
    row.brandName,
    row.brandDomain,
    row.methodology,
  ].join("|");
  // Legacy OpenRouter captures could count consulted pages as citations.
  return { row, mentioned: key, cited: `${key}|${hasApiSourceCapture(row)}` };
}

function rates(cells: Cells) {
  const result = new Map<string, number>();
  for (const [key, cell] of cells) {
    const value = rate(cell);
    if (value !== null) result.set(key, value);
  }
  return result;
}

function mean(values: number[]) {
  return values.length
    ? values.reduce((total, value) => total + value, 0) / values.length
    : null;
}

const round = (value: number | null) =>
  value === null ? null : Math.round(value * 10) / 10;

function metric(current: Cells, previous: Cells) {
  const now = rates(current);
  const before = rates(previous);
  const matched = [...now.keys()].filter((key) => before.has(key));
  // Without matched cells there is no comparison, so current covers every cell.
  const currentValue = matched.length
    ? mean(matched.map((key) => now.get(key) ?? 0))
    : mean([...now.values()]);
  const previousValue = mean(matched.map((key) => before.get(key) ?? 0));
  const value: AiTrendMetric = {
    current: round(currentValue),
    previous: round(previousValue),
    change:
      currentValue !== null && previousValue !== null
        ? round(currentValue - previousValue)
        : null,
    matchedCells: matched.length,
    currentCells: now.size,
    previousCells: before.size,
  };
  return { value, matched: new Set(matched) };
}

function engineCells(cells: Cells, engine: AiEngine): Cells {
  return new Map([...cells].filter(([, cell]) => cell.engine === engine));
}

const complete = (part: number, total: number) =>
  total > 0 && part / total >= MIN_COVERAGE;

function comparison(
  current: AiTrendCoverage,
  previous: AiTrendCoverage,
  matchedCells: number,
): AiTrendComparison {
  if (!current.runs) return "no_data";
  if (!previous.runs) return "no_previous";
  if (!matchedCells) return "scope_changed";
  return complete(current.answered, current.expected) &&
    complete(previous.answered, previous.expected)
    ? "comparable"
    : "incomplete";
}

/** Run rate over the given cells, or over every cell when none match. */
function runRate(rows: KeyedRow[], matched: Set<string>, measure: Measure) {
  const tally = { answers: 0, hits: 0 };
  for (const entry of rows) {
    if (!matched.size || matched.has(entry[measure]))
      addAnswer(tally, entry.row, measure);
  }
  return round(rate(tally));
}

/**
 * Compares the latest `days` with the `days` before on neutral prompts from
 * finished runs from every trigger. Each period rate is the mean of cell
 * rates over cells collected in both periods.
 */
export async function loadAiTrend(input: AiTrendInput): Promise<AiTrend> {
  const end = Date.now();
  const split = new Date(end - input.days * DAY_MS).toISOString();
  const start = new Date(end - 2 * input.days * DAY_MS).toISOString();
  const runs = await listTrendRuns(input.projectId, start);
  const rowsByRun = groupByProp(
    await getTrendObservations(runs.map((run) => run.id)),
    "runId",
  );
  const periods = {
    current: emptyPeriod(),
    previous: emptyPeriod(),
  };
  const methodologies = new Set<TrendRow["methodology"]>();
  const availableApiEngines = new Set<DiagnosticApiEngine>();
  const runRows = runs.map((run) => {
    const period = run.createdAt > split ? periods.current : periods.previous;
    const all = rowsByRun[run.id] ?? [];
    for (const row of all) {
      if (!row.branded && aiEngineIsDiagnosticApi(row.engine))
        availableApiEngines.add(row.engine);
    }
    // Prompts that name the brand would always mention it.
    const rows = all.filter(
      (row) =>
        !row.branded &&
        (input.engines
          ? input.engines.includes(row.engine)
          : !aiEngineIsDiagnosticApi(row.engine)),
    );
    const coverage = emptyCoverage();
    if (rows.length || !input.engines) {
      addCoverage(coverage, rows);
      addCoverage(period.coverage, rows);
    }
    const keyed = rows.map((row) => keyedRow(row, run));
    for (const entry of keyed) {
      const { row } = entry;
      methodologies.add(row.methodology);
      for (const measure of measures) {
        const cells = period[measure];
        const key = entry[measure];
        const cell = cells.get(key) ?? {
          engine: row.engine,
          answers: 0,
          hits: 0,
        };
        addAnswer(cell, row, measure);
        cells.set(key, cell);
      }
    }
    return { run, coverage, keyed };
  });
  const { current, previous } = periods;
  const mentions = metric(current.mentioned, previous.mentioned);
  const citations = metric(current.cited, previous.cited);
  const status = comparison(
    current.coverage,
    previous.coverage,
    Math.max(mentions.matched.size, citations.matched.size),
  );
  // Rates stay visible in every state; only a fair comparison shows a change.
  const shown = ({ value }: ReturnType<typeof metric>) => ({
    ...value,
    change: status === "comparable" ? value.change : null,
  });
  const engines = new Set(
    [...current.mentioned.values(), ...previous.mentioned.values()].map(
      (cell) => cell.engine,
    ),
  );
  return {
    days: input.days,
    availableApiEngines: [...availableApiEngines],
    comparison: status,
    methodologies: [...methodologies],
    current: {
      start: split,
      end: new Date(end).toISOString(),
      coverage: current.coverage,
    },
    previous: { start, end: split, coverage: previous.coverage },
    mentions: shown(mentions),
    citations: shown(citations),
    engines: aiEngineSchema.options
      .filter((engine) => engines.has(engine))
      .map((engine) => {
        const forEngine = (measure: Measure) =>
          shown(
            metric(
              engineCells(current[measure], engine),
              engineCells(previous[measure], engine),
            ),
          );
        return {
          engine,
          mentions: forEngine("mentioned"),
          citations: forEngine("cited"),
        };
      }),
    runs: runRows
      .filter(({ coverage }) => !input.engines || coverage.runs > 0)
      .map(({ run, coverage, keyed }) => ({
        runId: run.id,
        createdAt: run.createdAt,
        mentionRate: runRate(keyed, mentions.matched, "mentioned"),
        citationRate: runRate(keyed, citations.matched, "cited"),
        coverage,
      })),
  };
}
