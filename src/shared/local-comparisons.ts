import { LocalPointStatus, type LocalGridPoint } from "./local-seo";

type Counts = {
  total: number;
  completed: number;
  found: number;
  top3: number;
  top10: number;
  rankTotal: number;
};

export function localCoveragePercent(
  n: number,
  completed: number,
  precision: 0 | 2 = 0,
) {
  const scale = 10 ** precision;
  return completed ? Math.round((n / completed) * 100 * scale) / scale : null;
}

export function summarizeLocalRanks(
  { rankTotal, ...counts }: Counts,
  precision: 0 | 2 = 0,
) {
  const { completed, found, top3, top10 } = counts;
  const coverage = (n: number) => localCoveragePercent(n, completed, precision);
  return {
    ...counts,
    top3Percent: coverage(top3),
    top10Percent: coverage(top10),
    visibilityPercent: coverage(found),
    averageRank: found ? Number((rankTotal / found).toFixed(1)) : null,
  };
}

type Point = LocalGridPoint & {
  id: string;
  status: LocalPointStatus;
  rank: number | null;
  resultsCount: number | null;
};

export function summarizeLocalPoints(
  points: Pick<Point, "status" | "rank">[],
  precision: 0 | 2 = 0,
) {
  const counts: Counts = {
    total: points.length,
    completed: 0,
    found: 0,
    top3: 0,
    top10: 0,
    rankTotal: 0,
  };
  for (const { status, rank } of points) {
    if (status !== LocalPointStatus.Completed) continue;
    counts.completed++;
    if (rank == null) continue;
    counts.found++;
    counts.rankTotal += rank;
    if (rank <= 3) counts.top3++;
    if (rank <= 10) counts.top10++;
  }
  return summarizeLocalRanks(counts, precision);
}

type Config = {
  latitude: number;
  longitude: number;
  gridSize: number;
  spacingKm: number;
  zoom: number;
  depth: number;
  languageCode: string;
  device: string;
} | null;

export function sameLocalArea(a: Config, b: Config) {
  return (
    !!a &&
    !!b &&
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    a.gridSize === b.gridSize &&
    a.spacingKm === b.spacingKm &&
    a.zoom === b.zoom &&
    a.depth === b.depth &&
    a.languageCode === b.languageCode &&
    a.device === b.device
  );
}

type Office = { cid: string | null; placeId: string | null };
type Result = Office & {
  pointId: string;
  rank: number;
  title: string;
  rating: number | null;
  reviews: number | null;
};

type Observation = {
  scan: { keywordId: string; trackerId: string };
  config: Config;
  points: Point[];
  results: Result[];
};

function change(
  before: number | null,
  after: number | null,
):
  | "appeared"
  | "disappeared"
  | "improved"
  | "declined"
  | "unchanged"
  | "missing" {
  if (before == null) return after == null ? "missing" : "appeared";
  if (after == null) return "disappeared";
  return before > after
    ? "improved"
    : before < after
      ? "declined"
      : "unchanged";
}

export function top3Delta(before: number, after: number, completed: number) {
  return completed
    ? Number((((after - before) / completed) * 100).toFixed(1))
    : null;
}

export function compareLocalScans(before: Observation, after: Observation) {
  if (
    before.scan.keywordId !== after.scan.keywordId ||
    before.scan.trackerId !== after.scan.trackerId ||
    !sameLocalArea(before.config, after.config)
  )
    return null;
  const pairs = after.points.flatMap((point) => {
    const earlier = before.points.find(
      (p) => p.row === point.row && p.col === point.col,
    );
    if (
      !earlier ||
      earlier.latitude !== point.latitude ||
      earlier.longitude !== point.longitude ||
      earlier.status !== LocalPointStatus.Completed ||
      point.status !== LocalPointStatus.Completed
    )
      return [];
    return [
      {
        before: earlier,
        after: point,
        change: change(earlier.rank, point.rank),
      },
    ];
  });
  const first = summarizeLocalPoints(pairs.map((p) => p.before));
  const last = summarizeLocalPoints(pairs.map((p) => p.after));
  return {
    pairs,
    first,
    last,
    partial:
      pairs.length !== before.points.length ||
      pairs.length !== after.points.length,
    improved: pairs.filter((p) => p.change === "improved").length,
    declined: pairs.filter((p) => p.change === "declined").length,
    appeared: pairs.filter((p) => p.change === "appeared").length,
    disappeared: pairs.filter((p) => p.change === "disappeared").length,
    // Use the common denominator before rounding. Subtracting rounded
    // endpoints would turn a one-cell gain on a 3×3 grid into 12 pp.
    delta: top3Delta(first.top3, last.top3, pairs.length),
  };
}

export function sameLocalBusiness(row: Office, office: Office) {
  return (
    (office.cid != null && row.cid === office.cid) ||
    (office.placeId != null && row.placeId === office.placeId)
  );
}

export function localBusinessIdentities({ cid, placeId }: Office) {
  const identities: string[] = [];
  if (cid) identities.push("cid:" + cid);
  if (placeId) identities.push("place:" + placeId);
  return identities;
}

function businessGrid(data: Observation, business: Office) {
  const ranks = new Map<string, number>();
  for (const result of data.results) {
    if (!sameLocalBusiness(result, business)) continue;
    const best = ranks.get(result.pointId);
    if (best === undefined || result.rank < best)
      ranks.set(result.pointId, result.rank);
  }
  return data.points.map((point) => ({
    ...point,
    rank: ranks.get(point.id) ?? null,
  }));
}

export function normalizeLocalBusinesses<T extends Office>(entries: T[]): T[] {
  const byPlace = new Map<string, string>();
  const byCid = new Map<string, string>();
  for (const row of entries) {
    if (row.placeId && row.cid) {
      byPlace.set(row.placeId, row.cid);
      byCid.set(row.cid, row.placeId);
    }
  }
  // An unidentified listing can still be displayed at a single point.
  // Never identify it by title or a per-scan database ID.
  return entries.map((entry) => {
    const cid =
      entry.cid ?? (entry.placeId ? byPlace.get(entry.placeId) : null) ?? null;
    const placeId = entry.placeId ?? (cid ? byCid.get(cid) : null) ?? null;
    return { ...entry, cid, placeId };
  });
}

export function localCompetitors(
  current: Observation,
  previous: Observation | undefined,
  target: Office,
  offices: Office[],
  pinned: string[] = [],
) {
  const comparison = previous && compareLocalScans(previous, current);
  const businesses = new Map<string, Result>();
  const entries =
    comparison && previous
      ? [...current.results, ...previous.results]
      : current.results;
  for (const row of normalizeLocalBusinesses(entries)) {
    if ((!row.cid && !row.placeId) || sameLocalBusiness(row, target)) continue;
    const [identity] = localBusinessIdentities(row);
    if (!businesses.has(identity)) businesses.set(identity, row);
  }
  const rivals = Array.from(businesses, ([identity, business]) => {
    const points = businessGrid(current, business);
    const summary = summarizeLocalPoints(points);
    const past =
      comparison && previous ? businessGrid(previous, business) : undefined;
    const trend =
      previous && past
        ? compareLocalScans(
            { ...previous, points: past },
            { ...current, points },
          )
        : null;
    const leadingPoints: Point[] = [];
    let ahead = 0,
      behind = 0;
    for (const point of points) {
      if (point.status !== LocalPointStatus.Completed || point.rank == null)
        continue;
      const rank = current.points.find((p) => p.id === point.id)?.rank;
      if (rank == null || rank > point.rank) {
        leadingPoints.push(point);
        if (rank != null) behind++;
      } else if (rank < point.rank) ahead++;
    }
    return {
      identity,
      pinned: localBusinessIdentities(business).some((id) =>
        pinned.includes(id),
      ),
      business,
      points,
      summary,
      trend,
      ahead,
      behind,
      leadingPoints,
      own: offices.some((office) => sameLocalBusiness(business, office)),
    };
  });
  rivals.sort(
    (a, b) =>
      b.summary.top3 - a.summary.top3 ||
      b.summary.found - a.summary.found ||
      a.business.title.localeCompare(b.business.title, "es"),
  );
  return rivals;
}
