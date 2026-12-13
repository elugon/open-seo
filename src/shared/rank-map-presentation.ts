import {
  LOCAL_RANK_DEPTH,
  localPointState,
  localPointLabel,
  type RankedPoint,
} from "./local-seo";
import type { compareLocalScans } from "./local-comparisons";

const light = "#ffffff";
const dark = "#17202a";
const unknown = { fill: "#475569", ink: light };
const first = { fill: "#06543c", ink: light };
const podium = { fill: "#087747", ink: light };
const lime = { fill: "#a3e635", ink: dark };
const yellow = { fill: "#facc15", ink: dark };
const orange = { fill: "#fb923c", ink: dark };
const red = { fill: "#c33132", ink: light };
const outside = { fill: "#831d35", ink: light };

export const RANK_BANDS = [
  { max: 1, ...first, label: "1" },
  { max: 3, ...podium, label: "2–3" },
  { max: 5, ...lime, label: "4–5" },
  { max: 10, ...yellow, label: "6–10" },
  { max: 15, ...orange, label: "11–15" },
  { max: LOCAL_RANK_DEPTH, ...red, label: "16–20" },
];

export const COVERAGE_BANDS = [
  { max: 0, ...outside, label: "0 %" },
  { max: 20, ...red, label: "1–20 %" },
  { max: 40, ...orange, label: "21–40 %" },
  { max: 60, ...yellow, label: "41–60 %" },
  { max: 80, ...podium, label: "61–80 %" },
  { max: 100, ...first, label: "81–100 %" },
];

function bandFor(bands: typeof RANK_BANDS, value: number | null) {
  return value == null || value < 0
    ? unknown
    : (bands.find(({ max }) => value <= max) ?? unknown);
}

export function rankFill(position: number | null) {
  return bandFor(RANK_BANDS, position).fill;
}

export function rankInk(position: number | null) {
  return bandFor(RANK_BANDS, position).ink;
}

// Keep the legend and the pin on the same side of each threshold after rounding.
// A very small non-zero coverage should never be presented as a measured zero.
function displayPercent(value: number | null) {
  return value == null || value <= 0 || value >= 100
    ? value
    : Math.min(99, Math.max(1, Math.round(value)));
}

function coverageLabel(value: number | null) {
  if (value == null) return "–";
  if (value > 0 && value < 1) return "<1%";
  if (value > 99 && value < 100) return ">99%";
  return Math.round(value) + "%";
}

export function coverageMarker(value: number | null) {
  const { fill, ink } = bandFor(COVERAGE_BANDS, displayPercent(value));
  return {
    fill,
    ink,
    label: coverageLabel(value),
    description:
      value == null
        ? "Sin datos"
        : "Cobertura del " + value.toLocaleString("es-ES") + " %",
  };
}

export const RANK_STATES = {
  outside: { ...outside, label: "20+", description: "Fuera del top 20" },
  short: {
    ...unknown,
    label: "0/N",
    description: "Ficha ausente entre N resultados",
  },
  empty: {
    fill: "#20252d",
    ink: light,
    label: "S/R",
    description: "Sin resultados",
  },
  pending: { fill: "#e2e8f0", ink: dark, label: "…", description: "Pendiente" },
  failed: {
    fill: "#6b21a8",
    ink: light,
    label: "!",
    description: "Error de búsqueda",
  },
  missing: { ...unknown, label: "–", description: "Sin datos suficientes" },
};

export function rankLegendStates(points: RankedPoint[]) {
  const states = new Set<string>(points.map(localPointState));
  return Object.entries(RANK_STATES).flatMap(([key, marker]) =>
    states.has(key) ? [marker] : [],
  );
}

export function rankMarker(point: RankedPoint) {
  const state = localPointState(point);
  const description = localPointLabel(point);
  if (state === "ranked")
    return {
      fill: rankFill(point.rank),
      ink: rankInk(point.rank),
      label: String(point.rank),
      description: description.replace("#", "Posición "),
    };
  const marker = RANK_STATES[state];
  return {
    ...marker,
    label: state === "short" ? `0/${point.resultsCount}` : marker.label,
    description,
  };
}

export type LocalRankChange = NonNullable<
  ReturnType<typeof compareLocalScans>
>["pairs"][number]["change"];
export const VARIATION_STATES = {
  improved: { ...podium, label: "↑", description: "Mejora" },
  declined: { ...red, label: "↓", description: "Empeora" },
  appeared: { ...first, label: "+", description: "Aparece" },
  disappeared: { ...outside, label: "−", description: "Desaparece" },
  unchanged: {
    fill: "#dbeafe",
    ink: dark,
    label: "=",
    description: "Sin cambio",
  },
  missing: { ...unknown, label: "–", description: "Sin aparición" },
  unpaired: { ...unknown, label: "?", description: "Sin comparar" },
};

export function variationMarker(point: {
  change?: LocalRankChange;
  rank: number | null;
  previousRank?: number | null;
}) {
  const marker = VARIATION_STATES[point.change ?? "unpaired"];
  if (
    point.previousRank == null ||
    point.rank == null ||
    point.previousRank === point.rank
  )
    return marker;
  return {
    ...marker,
    label: marker.label + Math.abs(point.previousRank - point.rank),
    description:
      marker.description +
      " del puesto " +
      point.previousRank +
      " al " +
      point.rank,
  };
}
