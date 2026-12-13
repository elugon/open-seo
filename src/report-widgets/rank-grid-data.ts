import { localSummaryCoverage } from "../shared/local-summary";
import { DistanceUnit } from "../shared/distance-unit";
import { readMapGrant } from "../shared/report-map";
import { LocalPointStatus } from "../shared/local-seo";
import { summarizeLocalPoints } from "../shared/local-comparisons";
import {
  coverageMarker,
  rankFill,
  rankInk,
} from "../shared/rank-map-presentation";

export type GridPoint = {
  row: number;
  col: number;
  lat: number;
  lng: number;
  rank: number | null;
  status: LocalPointStatus;
  resultsCount?: number | null;
  top?: string | null;
};

type GridKeyword = { keyword: string; points: GridPoint[] };

export type RankGridConfig = {
  coverage: boolean;
  spacingKm?: number;
  // Reports saved before units were configurable carry none and read km.
  distanceUnit: DistanceUnit;
  keywords: GridKeyword[];
};

export const ALL = "__all__";

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export const MAX_CELLS = 400;
export function parseConfig(raw: string): RankGridConfig | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  const cfg = data;
  if (
    !Array.isArray(cfg.keywords) ||
    cfg.keywords.length === 0 ||
    cfg.keywords.length > 100
  )
    return null;
  const keywords: GridKeyword[] = [];
  for (const kw of cfg.keywords) {
    if (
      !isRecord(kw) ||
      typeof kw.keyword !== "string" ||
      !Array.isArray(kw.points) ||
      kw.points.length > MAX_CELLS
    )
      return null;
    const points: GridPoint[] = [];
    for (const pt of kw.points) {
      if (
        !isRecord(pt) ||
        !isFiniteNumber(pt.row) ||
        !isFiniteNumber(pt.col) ||
        !isFiniteNumber(pt.lat) ||
        !isFiniteNumber(pt.lng) ||
        Math.abs(pt.lat) > 85 ||
        Math.abs(pt.lng) > 180
      )
        return null;
      points.push({
        row: pt.row,
        col: pt.col,
        lat: pt.lat,
        lng: pt.lng,
        rank: isFiniteNumber(pt.rank) ? pt.rank : null,
        status:
          pt.status === LocalPointStatus.Failed ||
          pt.status === LocalPointStatus.Pending
            ? pt.status
            : LocalPointStatus.Completed,
        resultsCount: isFiniteNumber(pt.resultsCount)
          ? pt.resultsCount
          : undefined,
        top: typeof pt.top === "string" ? pt.top : null,
      });
    }
    keywords.push({ keyword: kw.keyword, points });
  }
  return {
    coverage: cfg.metric === "coverage",
    spacingKm: isFiniteNumber(cfg.spacingKm) ? cfg.spacingKm : undefined,
    distanceUnit:
      cfg.distanceUnit === DistanceUnit.Mi ? DistanceUnit.Mi : DistanceUnit.Km,
    keywords,
  };
}

// The server signs one grant per grid, its area centered on the grid. Grids
// close together can each sit inside the other's area, so the one centered
// nearest this grid is the one signed for it.
export function grantFor(cfg: RankGridConfig, grants: string[]) {
  const points = cfg.keywords.flatMap((k) => k.points);
  if (points.length === 0) return undefined;
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const south = Math.min(...lats);
  const north = Math.max(...lats);
  const west = Math.min(...lngs);
  const east = Math.max(...lngs);
  let best: { grant: string; distance: number } | undefined;
  for (const grant of grants) {
    const area = readMapGrant(grant)?.area;
    if (
      !area ||
      area.south > south ||
      area.north < north ||
      area.west > west ||
      area.east < east
    )
      continue;
    const distance =
      Math.abs(area.south + area.north - south - north) +
      Math.abs(area.west + area.east - west - east);
    if (!best || distance < best.distance) best = { grant, distance };
  }
  return best?.grant;
}

// Older reports show the mean over ranked results only. The coverage
// denominator instead includes completed searches that missed the listing.
export function aggregatePin(points: GridPoint[], threshold: string | null) {
  if (threshold) {
    const stats = summarizeLocalPoints(points, 2);
    const metric = threshold === "3" ? 3 : threshold === "10" ? 10 : 20;
    return coverageMarker(localSummaryCoverage(stats, metric).percent);
  }
  const ranks = points.map((p) => p.rank).filter((rank) => rank !== null);
  const mean = ranks.length
    ? ranks.reduce((sum, r) => sum + r, 0) / ranks.length
    : null;
  return {
    label: mean?.toLocaleString("es-ES", { maximumFractionDigits: 1 }) ?? "–",
    fill: rankFill(mean),
    ink: rankInk(mean),
  };
}
