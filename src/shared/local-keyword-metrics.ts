import {
  sameLocalArea,
  type summarizeLocalRanks,
  top3Delta,
} from "./local-comparisons";
import { LocalScanStatus } from "./local-seo";

type Summary = ReturnType<typeof summarizeLocalRanks>;
type Scan = {
  keywordId: string;
  trackerId: string;
  createdAt: string;
  status: LocalScanStatus;
  config: Parameters<typeof sameLocalArea>[0];
  summary?: Summary;
};

export function hasSmallLocalSample({
  found,
  completed,
}: Pick<Summary, "found" | "completed">) {
  return found > 0 && found < completed * 0.2;
}

/** Scans arrive newest first. Keep a usable result while a new check is queued. */
export function latestKeywordScan<T extends Scan>(
  scans: T[],
  keywordId: string,
) {
  const dates = scans.filter((scan) => scan.keywordId === keywordId);
  return dates.find((scan) => scan.summary?.completed) ?? dates[0];
}

export function localKeywordMetrics(current: Scan | undefined, scans: Scan[]) {
  const summary = current?.summary;
  const previous =
    current &&
    scans.find(
      (scan) =>
        scan.trackerId === current.trackerId &&
        scan.keywordId === current.keywordId &&
        scan.createdAt < current.createdAt &&
        scan.summary?.completed,
    );
  const before = previous?.summary;
  const delta =
    current?.status === LocalScanStatus.Completed &&
    previous?.status === LocalScanStatus.Completed &&
    summary &&
    before &&
    summary.completed === summary.total &&
    before.completed === before.total &&
    summary.completed === before.completed &&
    sameLocalArea(previous.config, current.config)
      ? top3Delta(before.top3, summary.top3, summary.completed)
      : null;
  return localKeywordFlags(summary, delta);
}

export function localKeywordFlags(
  summary: Summary | undefined,
  delta: number | null,
) {
  return {
    delta,
    present: !!summary?.found,
    absent: !!summary?.completed && !summary.found,
    opportunity: !!summary && summary.top10 > summary.top3,
    deep: !!summary && summary.found > summary.top10,
    improved: delta != null && delta > 0,
    declined: delta != null && delta < 0,
    smallSample: !!summary && hasSmallLocalSample(summary),
  };
}
