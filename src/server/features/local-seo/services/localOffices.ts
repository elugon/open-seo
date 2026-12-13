import { groupBy } from "remeda";
import type { z } from "zod";
import {
  localBusinessIdentities,
  sameLocalArea,
  top3Delta,
  summarizeLocalRanks,
} from "@/shared/local-comparisons";
import { LocalScanStatus } from "@/shared/local-seo";
import { AppError } from "@/server/lib/errors";
import type {
  localOfficeSchema,
  localRivalSchema,
} from "@/types/schemas/local-seo";
import { LocalSeoRepository as repo } from "../repositories/LocalSeoRepository";
import { LocalProfileService } from "./LocalProfileService";

type Recent = Awaited<ReturnType<typeof repo.recentOfficeSummaries>>;
function coverage(scans: Recent["scans"]) {
  const counts = {
    total: 0,
    completed: 0,
    top3: 0,
    top10: 0,
    found: 0,
    rankTotal: 0,
  };
  for (const scan of scans) {
    counts.total += scan.total;
    counts.completed += scan.completed;
    counts.top3 += scan.top3;
    counts.top10 += scan.top10;
    counts.found += scan.found;
    counts.rankTotal += scan.rankTotal;
  }
  return summarizeLocalRanks(counts, 2);
}

export async function listTrackers(projectId: string) {
  const [trackers, profiles, recent] = await Promise.all([
    repo.listTrackers(projectId),
    LocalProfileService.latestProfiles(projectId),
    repo.recentOfficeSummaries(projectId),
  ]);
  const byOffice = groupBy(recent.checks, (row) => row.trackerId);
  const byCheck = groupBy(recent.scans, (row) => row.checkId);
  return trackers.map((tracker) => {
    const profile = profiles.get(tracker.id);
    const [latest, previous] = byOffice[tracker.id] ?? [];
    const current = byCheck[latest?.id] ?? [];
    const prior = byCheck[previous?.id] ?? [];
    const now = coverage(current);
    const before = coverage(prior);
    // Changing the basket of keywords can otherwise look like a ranking gain.
    const comparable =
      latest?.status === LocalScanStatus.Completed &&
      previous?.status === LocalScanStatus.Completed &&
      sameLocalArea(latest.config, previous.config) &&
      current.length === prior.length &&
      current.every((scan) =>
        prior.some((other) => other.keywordId === scan.keywordId),
      );
    return {
      ...tracker,
      rating: profile?.rating ?? null,
      reviews: profile?.reviews ?? null,
      lastCheckAt: latest?.createdAt ?? null,
      status: latest?.status ?? null,
      visibilityPercent:
        latest?.status === LocalScanStatus.Completed
          ? now.visibilityPercent
          : null,
      top3Percent:
        latest?.status === LocalScanStatus.Completed ? now.top3Percent : null,
      top3Delta:
        comparable && now.completed === before.completed
          ? top3Delta(before.top3, now.top3, now.completed)
          : null,
    };
  });
}

export async function setOffice(input: z.infer<typeof localOfficeSchema>) {
  const { projectId, trackerId, alias, archived } = input;
  const tracker = await repo.getTracker(projectId, trackerId);
  if (!tracker) throw new AppError("NOT_FOUND");
  const changesArchive =
    archived !== undefined && archived !== Boolean(tracker.archivedAt);
  if (!changesArchive && alias === undefined) return;
  if (
    changesArchive &&
    archived &&
    (await repo.getActiveCheck(projectId, trackerId))
  )
    throw new AppError("CONFLICT");
  await repo.updateOffice(projectId, trackerId, {
    ...(alias !== undefined ? { alias } : {}),
    ...(changesArchive
      ? { archivedAt: archived ? new Date().toISOString() : null }
      : {}),
  });
}

export async function setRival({
  projectId,
  trackerId,
  identity,
  pinned,
}: z.infer<typeof localRivalSchema>) {
  const tracker = await repo.getTracker(projectId, trackerId);
  if (!tracker || tracker.archivedAt) throw new AppError("NOT_FOUND");
  const rival = await repo.findRival(projectId, trackerId, identity);
  if (pinned && !rival) throw new AppError("VALIDATION_ERROR");
  await repo.setRival(
    trackerId,
    rival ? localBusinessIdentities(rival) : [identity],
    pinned,
  );
}
