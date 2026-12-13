import { type DistanceUnit, formatDistance } from "@/shared/distance-unit";
import { localPointOffsetKm, type LocalGridPoint } from "@/shared/local-seo";

const directions = [
  ["noroeste", "norte", "noreste"],
  ["oeste", "", "este"],
  ["suroeste", "sur", "sureste"],
];

export function searchedFrom(
  point: LocalGridPoint,
  center: { latitude: number; longitude: number },
  unit: DistanceUnit,
) {
  const { north, east } = localPointOffsetKm(center, point);
  if (!north && !east) return "Centro de la medición";
  const direction = directions[1 - Math.sign(north)][1 + Math.sign(east)];
  const distance = formatDistance(Math.hypot(north, east), unit).replace(
    ".",
    ",",
  );
  return `${distance} al ${direction} del centro de la medición`;
}
