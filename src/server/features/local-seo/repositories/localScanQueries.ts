import { and, asc, eq } from "drizzle-orm";
import { sortBy } from "remeda";
import { db } from "@/db";
import {
  localRankBusinesses,
  localRankChecks,
  localRankPoints,
  localRankResults,
  localRankScans,
} from "@/db/schema";

export async function getScanCheck(
  projectId: string,
  scanId: string,
  trackerId?: string,
) {
  const [row] = await db
    .select({ check: localRankChecks })
    .from(localRankScans)
    .innerJoin(
      localRankChecks,
      and(
        eq(localRankChecks.id, localRankScans.checkId),
        eq(localRankChecks.projectId, localRankScans.projectId),
        eq(localRankChecks.trackerId, localRankScans.trackerId),
      ),
    )
    .where(
      and(
        eq(localRankScans.projectId, projectId),
        eq(localRankScans.id, scanId),
        trackerId ? eq(localRankScans.trackerId, trackerId) : undefined,
      ),
    );
  return row?.check;
}

export async function getScanSnapshot(
  projectId: string,
  scanId: string,
  checkId: string,
) {
  // A workflow can finish between reads. Return the polling status and all
  // grid rows from one statement, including points with no matching listings.
  const rows = await db
    .select({
      scan: localRankScans,
      point: localRankPoints,
      rank: localRankResults.rank,
      business: {
        id: localRankBusinesses.id,
        title: localRankBusinesses.title,
        cid: localRankBusinesses.cid,
        placeId: localRankBusinesses.placeId,
        address: localRankBusinesses.address,
        rating: localRankBusinesses.rating,
        reviews: localRankBusinesses.reviews,
      },
    })
    .from(localRankScans)
    .leftJoin(localRankPoints, eq(localRankPoints.scanId, localRankScans.id))
    .leftJoin(
      localRankResults,
      eq(localRankResults.pointId, localRankPoints.id),
    )
    .leftJoin(
      localRankBusinesses,
      and(
        eq(localRankBusinesses.id, localRankResults.businessId),
        eq(localRankBusinesses.scanId, localRankScans.id),
      ),
    )
    .where(
      and(
        eq(localRankScans.projectId, projectId),
        eq(localRankScans.id, scanId),
        eq(localRankScans.checkId, checkId),
      ),
    )
    .orderBy(asc(localRankResults.rank));
  if (!rows.length) return null;
  const points = new Map<string, typeof localRankPoints.$inferSelect>();
  const results = [];
  for (const { point, rank, business } of rows) {
    if (!point) continue;
    points.set(point.id, point);
    if (business && rank != null)
      results.push({ pointId: point.id, ...business, rank });
  }
  return {
    scan: rows[0].scan,
    points: sortBy(
      [...points.values()],
      (p) => p.row,
      (p) => p.col,
    ),
    results,
  };
}
