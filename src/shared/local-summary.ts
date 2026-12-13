import { groupBy, sort } from "remeda";
import {
  compareLocalScans,
  localBusinessIdentities,
  normalizeLocalBusinesses,
  sameLocalArea,
  sameLocalBusiness,
  summarizeLocalPoints,
  localCoveragePercent,
  top3Delta,
} from "./local-comparisons";
import { localKeywordFlags } from "./local-keyword-metrics";
import {
  localPointState,
  LocalPointStatus,
  LocalScanStatus,
  type LocalGridPoint,
} from "./local-seo";

type Row = LocalGridPoint & {
  checkId: string;
  id: string;
  keywordId: string;
  scanId: string;
  keyword: string;
  rank: number | null;
  status: LocalPointStatus;
  resultsCount: number | null;
};
type Measurement = {
  check: { id: string; createdAt: string; status: LocalScanStatus };
  config: Parameters<typeof sameLocalArea>[0];
};
type Office = Parameters<typeof sameLocalBusiness>[0];
type Leader = Office & { pointId: string; title: string; rank: number };

function summarize(rows: Row[]) {
  const summary = summarizeLocalPoints(rows, 2);
  const counts = {
    short: 0,
    empty: 0,
    unknown: 0,
    missing: 0,
    failed: 0,
    pending: 0,
  };
  for (const point of rows) {
    const state = localPointState(point);
    if (state === "outside") counts.missing++;
    else if (state === "missing") counts.unknown++;
    else if (state !== "ranked") counts[state]++;
  }
  return { ...summary, ...counts };
}

export function searchBreakdown(s: ReturnType<typeof summarize>) {
  const coverage = localCoveragePercent(s.completed, s.total, 2);
  const rows: [string, number][] = [
    ["Previstas", s.total],
    ["Completadas", s.completed],
    ["Ficha encontrada", s.found],
    ["Fuera del top 20", s.missing],
    ["Ficha ausente en listas de 1 a 19 resultados", s.short],
    ["Sin resultados", s.empty],
    ["Errores de búsqueda", s.failed],
  ];
  if (s.pending) rows.push(["Pendientes", s.pending]);
  if (s.unknown) rows.push(["Sin datos suficientes", s.unknown]);
  return { coverage, rows };
}

export function localSummaryCoverage(
  summary: ReturnType<typeof summarizeLocalPoints>,
  threshold: 3 | 10 | 20,
) {
  const count =
    threshold === 3
      ? summary.top3
      : threshold === 10
        ? summary.top10
        : summary.found;
  const percent =
    threshold === 3
      ? summary.top3Percent
      : threshold === 10
        ? summary.top10Percent
        : summary.visibilityPercent;
  return { count, completed: summary.completed, percent };
}

function summarizeLeaders(leaders: Leader[], offices: Office[], rows: Row[]) {
  // Active checks may advance between the points and leaders queries.
  const completedIds = new Set(
    rows
      .filter((p) => p.status === LocalPointStatus.Completed)
      .map((p) => p.id),
  );
  const appearances = new Map<
    string,
    { title: string; pointIds: Set<string> }
  >();
  const byPoint = new Map<string, { title: string; rank: number }[]>();
  // Results arrive by rank, so duplicated aliases keep the best position.
  for (const entry of normalizeLocalBusinesses(leaders)) {
    if (
      !completedIds.has(entry.pointId) ||
      offices.some((office) => sameLocalBusiness(entry, office))
    )
      continue;
    const { pointId, title, rank } = entry;
    const [identity] = localBusinessIdentities(entry);
    if (identity) {
      const rival = appearances.get(identity) ?? {
        title,
        pointIds: new Set<string>(),
      };
      if (rival.pointIds.has(pointId)) continue;
      rival.pointIds.add(pointId);
      appearances.set(identity, rival);
    }
    const group = byPoint.get(pointId) ?? [];
    group.push({ title, rank });
    byPoint.set(pointId, group);
  }
  const rivals = sort(
    Array.from(appearances.values(), ({ title, pointIds }) => {
      const top3 = pointIds.size;
      const top3Percent = localCoveragePercent(top3, completedIds.size, 2);
      return { title, top3, top3Percent };
    }),
    (a, b) => b.top3 - a.top3 || a.title.localeCompare(b.title, "es"),
  );
  return { rivals, byPoint };
}

function compareKeywords(
  trackerId: string,
  current: Measurement,
  previous: Measurement | undefined,
  byKeyword: Record<string, Row[]>,
  prior: Row[],
) {
  const deltas = new Map<string, number>();
  if (
    !previous ||
    current.check.status !== LocalScanStatus.Completed ||
    previous.check.status !== LocalScanStatus.Completed ||
    !sameLocalArea(previous.config, current.config)
  )
    return { deltas, comparison: null };
  const beforeRows: Row[] = [];
  const afterRows: Row[] = [];
  for (const [keywordId, points] of Object.entries(
    groupBy(prior, (p) => p.keywordId),
  )) {
    const latest = byKeyword[keywordId];
    if (!latest) continue;
    const scan = { trackerId, keywordId };
    const result = compareLocalScans(
      { config: previous.config, scan, points, results: [] },
      { config: current.config, scan, points: latest, results: [] },
    );
    if (!result || result.partial || result.delta === null) continue;
    deltas.set(keywordId, result.delta);
    beforeRows.push(...points);
    afterRows.push(...latest);
  }
  if (!deltas.size) return { deltas, comparison: null };
  const before = summarize(beforeRows);
  const after = summarize(afterRows);
  return {
    deltas,
    comparison: {
      checkId: previous.check.id,
      createdAt: previous.check.createdAt,
      commonKeywords: deltas.size,
      before,
      after,
      delta: top3Delta(before.top3, after.top3, after.completed),
    },
  };
}

export function buildLocalSummary({
  trackerId,
  current,
  previous,
  rows,
  leaders,
  offices,
}: {
  trackerId: string;
  current: Measurement;
  previous?: Measurement;
  rows: Row[];
  leaders: Leader[];
  offices: Office[];
}) {
  const selected = rows.filter((row) => row.checkId === current.check.id);
  const summary = summarize(selected);
  const { byPoint, rivals } = summarizeLeaders(leaders, offices, selected);
  const byKeyword = groupBy(selected, (p) => p.keywordId);
  const { comparison, deltas } = compareKeywords(
    trackerId,
    current,
    previous,
    byKeyword,
    rows.filter((row) => row.checkId === previous?.check.id),
  );
  const keywords = Object.values(byKeyword).map((group) => {
    const { keywordId, scanId, keyword } = group[0];
    const delta = deltas.get(keywordId) ?? null;
    return { keywordId, scanId, keyword, summary: summarize(group), delta };
  });
  const points = Object.entries(
    groupBy(selected, (p) => `${p.row}:${p.col}`),
  ).map(([coordinate, group]) => {
    const { row, col, latitude, longitude } = group[0];
    return {
      id: coordinate,
      row,
      col,
      latitude,
      longitude,
      summary: summarize(group),
      keywords: sort(
        group.map(
          ({ id, keywordId, scanId, keyword, rank, status, resultsCount }) => ({
            pointId: id,
            keywordId,
            scanId,
            keyword,
            rank,
            status,
            resultsCount,
            rivals: byPoint.get(id) ?? [],
          }),
        ),
        (a, b) =>
          (a.rank ?? Infinity) - (b.rank ?? Infinity) ||
          a.keyword.localeCompare(b.keyword, "es"),
      ),
    };
  });
  const opportunities: Record<
    "near" | "deep" | "absent" | "declined",
    typeof keywords
  > = {
    near: [],
    deep: [],
    absent: [],
    declined: [],
  };
  for (const item of keywords) {
    const flags = localKeywordFlags(item.summary, item.delta);
    if (flags.opportunity) opportunities.near.push(item);
    if (flags.deep) opportunities.deep.push(item);
    if (flags.absent) opportunities.absent.push(item);
    if (flags.declined) opportunities.declined.push(item);
  }
  return {
    summary,
    points,
    keywords,
    visibleKeywords: keywords.filter((k) => k.summary.found > 0).length,
    rivals,
    comparison,
    opportunities,
  };
}
