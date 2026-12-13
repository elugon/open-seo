import { and, asc, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  localRankBusinesses as businesses,
  localRankChecks as checks,
  localRankConfigs as configs,
  localRankKeywords as keywords,
  localRankPoints as points,
  localProfileSnapshots as profiles,
  localRankResults as results,
  localRankScans as scans,
  localRankSchedules as schedules,
} from "@/db/schema";
import { LocalPointStatus, LocalScanStatus } from "@/shared/local-seo";

type Scope = { projectId: string; trackerId: string };

export async function summaryCheck(
  { projectId, trackerId }: Scope,
  checkId?: string,
  before?: string,
) {
  const [row] = await db
    .select({
      check: {
        id: checks.id,
        createdAt: checks.createdAt,
        completedAt: checks.completedAt,
        status: checks.status,
      },
      config: configs,
      profile: {
        status: profiles.status,
        capturedAt: profiles.capturedAt,
        category: profiles.category,
        rating: profiles.rating,
        reviews: profiles.reviews,
        photos: profiles.photos,
      },
      nextCheckAt: schedules.nextCheckAt,
    })
    .from(checks)
    .leftJoin(configs, eq(configs.checkId, checks.id))
    .leftJoin(profiles, eq(profiles.checkId, checks.id))
    .leftJoin(schedules, eq(schedules.trackerId, checks.trackerId))
    .where(
      and(
        eq(checks.projectId, projectId),
        eq(checks.trackerId, trackerId),
        checkId ? eq(checks.id, checkId) : undefined,
        before
          ? and(
              lt(checks.createdAt, before),
              eq(checks.status, LocalScanStatus.Completed),
            )
          : undefined,
      ),
    )
    .orderBy(
      desc(sql`case when ${checks.status} = 'completed' then 1 else 0 end`),
      desc(checks.createdAt),
      desc(checks.id),
    )
    .limit(1);
  return row;
}

export async function summaryPoints(
  { projectId, trackerId }: Scope,
  checkIds: string[],
) {
  return db
    .select({
      checkId: scans.checkId,
      keywordId: scans.keywordId,
      keyword: keywords.keyword,
      id: points.id,
      scanId: points.scanId,
      row: points.row,
      col: points.col,
      latitude: points.latitude,
      longitude: points.longitude,
      status: points.status,
      rank: points.rank,
      resultsCount: points.resultsCount,
    })
    .from(scans)
    .innerJoin(
      keywords,
      and(
        eq(keywords.id, scans.keywordId),
        eq(keywords.trackerId, scans.trackerId),
      ),
    )
    .innerJoin(points, eq(points.scanId, scans.id))
    .where(
      and(
        eq(scans.projectId, projectId),
        eq(scans.trackerId, trackerId),
        inArray(scans.checkId, checkIds),
      ),
    )
    .orderBy(asc(points.row), asc(points.col), asc(keywords.keyword));
}

export async function summaryLeaders(
  { projectId, trackerId }: Scope,
  checkId: string,
) {
  return db
    .select({
      pointId: points.id,
      rank: results.rank,
      title: businesses.title,
      cid: businesses.cid,
      placeId: businesses.placeId,
    })
    .from(scans)
    .innerJoin(points, eq(points.scanId, scans.id))
    .innerJoin(results, eq(results.pointId, points.id))
    .innerJoin(
      businesses,
      and(
        eq(businesses.id, results.businessId),
        eq(businesses.scanId, scans.id),
      ),
    )
    .where(
      and(
        eq(scans.projectId, projectId),
        eq(scans.trackerId, trackerId),
        eq(scans.checkId, checkId),
        eq(points.status, LocalPointStatus.Completed),
        lte(results.rank, 3),
      ),
    )
    .orderBy(asc(results.rank), asc(businesses.title));
}
