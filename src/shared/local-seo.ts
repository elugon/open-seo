import { type DistanceUnit, formatDistance } from "./distance-unit";

export enum LocalScanStatus {
  Queued = "queued",
  Running = "running",
  Completed = "completed",
  Partial = "partial",
  Failed = "failed",
}

export enum LocalPointStatus {
  Pending = "pending",
  Completed = "completed",
  Failed = "failed",
}

export const LOCAL_RANK_DEPTH = 20;

export function isLocalScanActive(status: LocalScanStatus) {
  return (
    status === LocalScanStatus.Queued || status === LocalScanStatus.Running
  );
}

export type LocalGridPoint = {
  row: number;
  col: number;
  latitude: number;
  longitude: number;
};

/**
 * Keep the same viewport at every point, wide enough for the grid spacing.
 *
 * Without an explicit zoom DataForSEO infers one per coordinate, which yields
 * "No Search Results" for some points and makes ranks incomparable across the
 * grid. A fixed zoom fails the other way: a mobile viewport at zoom 14 spans
 * only ~±1.5 km east-west at mid latitudes, so a business one 2-3 km grid step
 * to the side falls outside the viewport and reads as "not ranked". A world
 * tile is 40075·cos(lat)/2^z km wide and a portrait viewport ~1.5 tiles, so
 * the largest zoom whose viewport still spans ~1.25× the spacing is
 * log2(24045·cos(lat)/spacing).
 */
export function localGridZoom(spacingKm: number, latitude: number) {
  const cosine = Math.max(Math.abs(Math.cos((latitude * Math.PI) / 180)), 0.01);
  return Math.min(
    18,
    Math.max(4, Math.floor(Math.log2((24045 * cosine) / spacingKm))),
  );
}

/** The grid as a customer reads it, e.g. "9 puntos en 4 km". */
export function localAreaLabel(
  grid: { gridSize: number; spacingKm: number },
  unit: DistanceUnit,
) {
  return `${grid.gridSize * grid.gridSize} puntos en ${formatDistance((grid.gridSize - 1) * grid.spacingKm, unit).replace(".", ",")}`;
}

const KM_PER_LATITUDE_DEGREE = 110.574;
function kmPerLongitudeDegree(latitude: number) {
  return (
    111.32 * Math.max(Math.abs(Math.cos((latitude * Math.PI) / 180)), 0.01)
  );
}

/** Row zero is the northern edge; points are in row-major order. */
export function buildLocalGrid(
  center: { latitude: number; longitude: number },
  gridSize: number,
  spacingKm: number,
): LocalGridPoint[] {
  const middle = (gridSize - 1) / 2;
  const latitudeStep = spacingKm / KM_PER_LATITUDE_DEGREE;
  const longitudeStep = spacingKm / kmPerLongitudeDegree(center.latitude);
  return Array.from({ length: gridSize * gridSize }, (_, index) => {
    const row = Math.floor(index / gridSize);
    const col = index % gridSize;
    return {
      row,
      col,
      latitude: Number(
        (center.latitude + (middle - row) * latitudeStep).toFixed(7),
      ),
      longitude: Number(
        (center.longitude + (col - middle) * longitudeStep).toFixed(7),
      ),
    };
  });
}

/**
 * How far north and east of the grid's center a point is, in km. Read from the
 * point's own coordinates, so a saved check stays right after the tracker's
 * area changes.
 */
export function localPointOffsetKm(
  center: { latitude: number; longitude: number },
  point: { latitude: number; longitude: number },
) {
  const north = (point.latitude - center.latitude) * KM_PER_LATITUDE_DEGREE;
  const east =
    (point.longitude - center.longitude) *
    kmPerLongitudeDegree(center.latitude);
  return { north: Number(north.toFixed(2)), east: Number(east.toFixed(2)) };
}

export type RankedPoint = {
  status?: string;
  rank: number | null;
  resultsCount?: number | null;
};

export function localPointState(point: RankedPoint) {
  if (point.status === LocalPointStatus.Pending) return "pending";
  if (point.status === LocalPointStatus.Failed) return "failed";
  if (point.rank != null) return "ranked";
  // Older reports did not record result counts.
  if (
    point.resultsCount == null ||
    !Number.isSafeInteger(point.resultsCount) ||
    point.resultsCount < 0
  )
    return "missing";
  if (point.resultsCount === 0) return "empty";
  return point.resultsCount >= LOCAL_RANK_DEPTH ? "outside" : "short";
}

export function localPointLabel(point: RankedPoint) {
  const count = point.resultsCount;
  const results = count === 1 ? "1 resultado" : `${count} resultados`;
  switch (localPointState(point)) {
    case "pending":
      return "Pendiente";
    case "failed":
      return "Error de búsqueda";
    case "ranked":
      return count == null ? `#${point.rank}` : `#${point.rank} · ${results}`;
    case "outside":
      return `Fuera del top ${LOCAL_RANK_DEPTH} · ${results}`;
    case "short":
      return count === 1
        ? "Ficha ausente en el único resultado"
        : `Ficha ausente entre ${results}`;
    case "empty":
      return "Sin resultados";
    case "missing":
      return "Sin datos suficientes";
  }
}
