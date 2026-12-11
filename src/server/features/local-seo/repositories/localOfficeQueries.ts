import {
  and,
  asc,
  desc,
  eq,
  inArray,
  sql,
  lt,
  isNull,
  isNotNull,
  getTableColumns,
} from "drizzle-orm";
import { db } from "@/db";
import { runBatch } from "@/db/runBatch";
import { LocalScheduleRepository } from "./LocalScheduleRepository";
import {
  localRankConfigs,
  localRankRivals,
  localRankSchedules,
  localRankBusinesses,
  localRankChecks,
  localRankKeywords,
  localRankPoints,
  localRankScans,
  localRankTrackers,
} from "@/db/schema";
import type { LocalTrackerRow } from "./LocalSeoRepository";
export async function listOffices(projectId: string) {
  return db
    .select({ cid: localRankTrackers.cid, placeId: localRankTrackers.placeId })
    .from(localRankTrackers)
    .where(eq(localRankTrackers.projectId, projectId));
}

export async function listTrackers(projectId: string) {
  const counts = db
    .select({
      trackerId: localRankKeywords.trackerId,
      keywordCount: sql<number>`count(*)`.mapWith(Number).as("keyword_count"),
    })
    .from(localRankKeywords)
    .innerJoin(
      localRankTrackers,
      eq(localRankTrackers.id, localRankKeywords.trackerId),
    )
    .where(
      and(
        eq(localRankTrackers.projectId, projectId),
        isNull(localRankKeywords.archivedAt),
      ),
    )
    .groupBy(localRankKeywords.trackerId)
    .as("counts");

  return db
    .select({
      ...getTableColumns(localRankTrackers),
      keywordCount: sql<number>`coalesce(${counts.keywordCount},0)`.mapWith(
        Number,
      ),
      nextCheckAt: localRankSchedules.nextCheckAt,
    })
    .from(localRankTrackers)
    .leftJoin(counts, eq(counts.trackerId, localRankTrackers.id))
    .leftJoin(
      localRankSchedules,
      eq(localRankSchedules.trackerId, localRankTrackers.id),
    )
    .where(eq(localRankTrackers.projectId, projectId))
    .orderBy(desc(localRankTrackers.createdAt));
}

const pointCounts = {
  total: sql<number>`count(${localRankPoints.id})`.mapWith(Number),
  completed:
    sql<number>`sum(case when ${localRankPoints.status} = 'completed' then 1 else 0 end)`.mapWith(
      Number,
    ),
  found:
    sql<number>`sum(case when ${localRankPoints.status} = 'completed' and ${localRankPoints.rank} is not null then 1 else 0 end)`.mapWith(
      Number,
    ),
  top3: sql<number>`sum(case when ${localRankPoints.status} = 'completed' and ${localRankPoints.rank} <= 3 then 1 else 0 end)`.mapWith(
    Number,
  ),
  top10:
    sql<number>`sum(case when ${localRankPoints.status} = 'completed' and ${localRankPoints.rank} <= 10 then 1 else 0 end)`.mapWith(
      Number,
    ),
  rankTotal:
    sql<number>`sum(case when ${localRankPoints.status} = 'completed' then coalesce(${localRankPoints.rank}, 0) else 0 end)`.mapWith(
      Number,
    ),
};

export async function getScanSummaries(
  projectId: string,
  trackerId: string,
  checkIds: string[],
) {
  if (!checkIds.length) return [];
  return db
    .select({
      scanId: localRankScans.id,
      ...pointCounts,
    })
    .from(localRankScans)
    .leftJoin(localRankPoints, eq(localRankPoints.scanId, localRankScans.id))
    .where(
      and(
        eq(localRankScans.projectId, projectId),
        eq(localRankScans.trackerId, trackerId),
        inArray(localRankScans.checkId, checkIds),
      ),
    )
    .groupBy(localRankScans.id);
}

export async function recentOfficeSummaries(projectId: string) {
  const recent = db
    .select({
      id: localRankChecks.id,
      trackerId: localRankChecks.trackerId,
      createdAt: localRankChecks.createdAt,
      status: localRankChecks.status,
      position:
        sql<number>`row_number() over (partition by ${localRankChecks.trackerId} order by ${localRankChecks.createdAt} desc, ${localRankChecks.id} desc)`.as(
          "position",
        ),
    })
    .from(localRankChecks)
    .where(eq(localRankChecks.projectId, projectId))
    .as("recent");
  const checks = await db
    .select({
      id: recent.id,
      trackerId: recent.trackerId,
      status: recent.status,
      createdAt: recent.createdAt,
      config: localRankConfigs,
    })
    .from(recent)
    .leftJoin(localRankConfigs, eq(localRankConfigs.checkId, recent.id))
    .where(lt(recent.position, 3))
    .orderBy(asc(recent.position));
  const scans = await db
    .select({
      checkId: localRankScans.checkId,
      keywordId: localRankScans.keywordId,
      ...pointCounts,
    })
    .from(recent)
    .innerJoin(localRankScans, eq(localRankScans.checkId, recent.id))
    .innerJoin(localRankPoints, eq(localRankPoints.scanId, localRankScans.id))
    .where(lt(recent.position, 3))
    .groupBy(localRankScans.checkId, localRankScans.keywordId);
  return { checks, scans };
}

export async function configs(
  projectId: string,
  trackerId: string,
  ids: string[],
) {
  if (!ids.length) return [];
  return db
    .select(getTableColumns(localRankConfigs))
    .from(localRankConfigs)
    .innerJoin(
      localRankChecks,
      eq(localRankChecks.id, localRankConfigs.checkId),
    )
    .where(
      and(
        eq(localRankChecks.projectId, projectId),
        eq(localRankChecks.trackerId, trackerId),
        inArray(localRankChecks.id, ids),
      ),
    );
}

export async function updateOffice(
  projectId: string,
  trackerId: string,
  changes: Partial<Pick<LocalTrackerRow, "alias" | "archivedAt">>,
) {
  await runBatch((tx) => {
    const update = tx
      .update(localRankTrackers)
      .set(changes)
      .where(
        and(
          eq(localRankTrackers.projectId, projectId),
          eq(localRankTrackers.id, trackerId),
        ),
      );
    return changes.archivedAt
      ? [
          LocalScheduleRepository.pauseStatement(tx, projectId, trackerId),
          update,
        ]
      : [update];
  });
}
export async function listRivals(trackerId: string) {
  return db
    .select({ identity: localRankRivals.identity })
    .from(localRankRivals)
    .where(eq(localRankRivals.trackerId, trackerId));
}
export async function findRival(
  projectId: string,
  trackerId: string,
  identity: string,
) {
  // Only trust pairs observed by this office, including on earlier dates.
  const { cid, placeId } = localRankBusinesses;
  const byCid = identity.startsWith("cid:");
  const value = identity.slice(identity.indexOf(":") + 1);
  const [business] = await db
    .select({ cid, placeId })
    .from(localRankBusinesses)
    .innerJoin(
      localRankScans,
      eq(localRankScans.id, localRankBusinesses.scanId),
    )
    .where(
      and(
        eq(localRankScans.projectId, projectId),
        eq(localRankScans.trackerId, trackerId),
        eq(byCid ? cid : placeId, value),
      ),
    )
    .orderBy(
      desc(isNotNull(byCid ? placeId : cid)),
      desc(localRankScans.createdAt),
    )
    .limit(1);
  return business;
}
export async function setRival(
  trackerId: string,
  identities: string[],
  pinned: boolean,
) {
  if (pinned)
    await db
      .insert(localRankRivals)
      .values(identities.map((identity) => ({ trackerId, identity })))
      .onConflictDoNothing();
  else
    await db
      .delete(localRankRivals)
      .where(
        and(
          eq(localRankRivals.trackerId, trackerId),
          inArray(localRankRivals.identity, identities),
        ),
      );
}
