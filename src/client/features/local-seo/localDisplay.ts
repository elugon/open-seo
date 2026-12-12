import type {
  getLocalScan,
  getLocalTracker,
} from "@/serverFunctions/local-seo";
import { LocalScanStatus } from "@/shared/local-seo";

export type LocalTrackerData = Awaited<ReturnType<typeof getLocalTracker>>;
export type LocalScanData = Awaited<ReturnType<typeof getLocalScan>>;

export const localStatusLabel = {
  [LocalScanStatus.Queued]: "En cola",
  [LocalScanStatus.Running]: "En curso",
  [LocalScanStatus.Partial]: "Parcial",
  [LocalScanStatus.Failed]: "Fallida",
  [LocalScanStatus.Completed]: "Completada",
};

export function localDate(value: string | number) {
  return new Date(value).toLocaleString("es-ES", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Madrid",
  });
}

export function localPercent(value: number | null) {
  return value == null ? "—" : value.toLocaleString("es-ES") + " %";
}

export function localDelta(value: number | null) {
  return value == null
    ? "—"
    : value.toLocaleString("es-ES", { signDisplay: "exceptZero" }) + " pp";
}
