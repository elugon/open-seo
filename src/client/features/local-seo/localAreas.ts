import { entries } from "remeda";
import type { DistanceUnit } from "@/shared/distance-unit";
import { localAreaLabel } from "@/shared/local-seo";

// Grid size and spacing as the area a customer would recognize. The width is
// (gridSize - 1) × spacing, and each point is one paid search per keyword.
export const LOCAL_AREAS = {
  neighborhood: { name: "Barrio", gridSize: 3, spacingKm: 1 },
  town: { name: "Municipio", gridSize: 3, spacingKm: 2 },
  city: { name: "Ciudad", gridSize: 5, spacingKm: 2 },
  metro: { name: "Área metropolitana", gridSize: 5, spacingKm: 5 },
} as const;
export type LocalArea = keyof typeof LOCAL_AREAS;

/** Picker items, e.g. "Municipio · 9 puntos en 4 km". */
export function localAreaItems(unit: DistanceUnit) {
  return entries(LOCAL_AREAS).map(([value, area]) => ({
    value,
    label: `${area.name} · ${localAreaLabel(area, unit)}`,
  }));
}

/** The area a tracker's grid matches, or null for a grid saved before areas
 *  replaced free-form grid settings. */
export function localAreaOf(grid: { gridSize: number; spacingKm: number }) {
  return (
    entries(LOCAL_AREAS).find(
      ([, area]) =>
        area.gridSize === grid.gridSize && area.spacingKm === grid.spacingKm,
    )?.[0] ?? null
  );
}
