import { and, asc, desc, eq, inArray, lt, lte, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { db } from "@/db";
import { runBatch } from "@/db/runBatch";
import {
  localActivities as activities,
  localRankTrackers as trackers,
  user,
  localRankChecks as checks,
  localProfileSnapshots as profiles,
  localProfileCategories as categories,
  localProfileHours as hours,
} from "@/db/schema";
import type {
  localProfileHistorySchema,
  shareLocalActivitySchema,
} from "@/types/schemas/local-profile";

async function saveProfile(
  profile: typeof profiles.$inferInsert,
  secondary: string[] = [],
  timetable: Omit<typeof hours.$inferInsert, "checkId">[] = [],
) {
  const { checkId } = profile;
  await runBatch((tx) => [
    tx.insert(profiles).values(profile),
    ...secondary.map((category) =>
      tx.insert(categories).values({ checkId, category }),
    ),
    ...timetable.map((span) => tx.insert(hours).values({ checkId, ...span })),
  ]);
}

async function latestProfiles(projectId: string) {
  const ranked = db
    .select({
      trackerId: checks.trackerId,
      rating: profiles.rating,
      reviews: profiles.reviews,
      capturedAt: profiles.capturedAt,
      position:
        sql<number>`row_number() over (partition by ${checks.trackerId} order by ${profiles.capturedAt} desc, ${profiles.checkId} desc)`.as(
          "position",
        ),
    })
    .from(checks)
    .innerJoin(profiles, eq(profiles.checkId, checks.id))
    .where(
      and(eq(checks.projectId, projectId), eq(profiles.status, "completed")),
    )
    .as("ranked");
  const rows = await db.select().from(ranked).where(eq(ranked.position, 1));
  return new Map(
    rows.map(({ trackerId, rating, reviews, capturedAt }) => [
      trackerId,
      { rating, reviews, capturedAt },
    ]),
  );
}

const PAGE_SIZE = 24;
async function history({
  projectId,
  trackerId,
  before,
}: z.infer<typeof localProfileHistorySchema>) {
  const rows = await db
    .select({ profile: profiles })
    .from(profiles)
    .innerJoin(checks, eq(checks.id, profiles.checkId))
    .where(
      and(
        eq(checks.projectId, projectId),
        eq(checks.trackerId, trackerId),
        before &&
          or(
            lt(profiles.capturedAt, before.capturedAt),
            and(
              eq(profiles.capturedAt, before.capturedAt),
              lt(profiles.checkId, before.checkId),
            ),
          ),
      ),
    )
    .orderBy(desc(profiles.capturedAt), desc(profiles.checkId))
    .limit(PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  const ids = page.map((row) => row.profile.checkId);
  const [extras, spans] = await Promise.all([
    db
      .select()
      .from(categories)
      .where(inArray(categories.checkId, ids))
      .orderBy(asc(categories.category)),
    db
      .select()
      .from(hours)
      .where(inArray(hours.checkId, ids))
      .orderBy(asc(hours.weekday), asc(hours.slot)),
  ]);
  const last = page.at(-1)?.profile;
  return {
    items: page.map(({ profile }) => ({
      ...profile,
      categories: extras
        .filter((c) => c.checkId === profile.checkId)
        .map((c) => c.category),
      hours: spans
        .filter((s) => s.checkId === profile.checkId)
        .map(({ weekday, opens, closes }) => ({ weekday, opens, closes })),
    })),
    next:
      rows.length > PAGE_SIZE && last
        ? { capturedAt: last.capturedAt, checkId: last.checkId }
        : null,
  };
}

const activityFields = {
  occurredOn: activities.occurredOn,
  category: activities.category,
  description: activities.description,
};
const activityOrder = [
  desc(activities.occurredOn),
  desc(activities.createdAt),
  desc(activities.id),
];

function activityScope(
  projectId: string,
  trackerId: string,
  sharedOnly: boolean,
) {
  return and(
    eq(trackers.projectId, projectId),
    eq(trackers.id, trackerId),
    sharedOnly ? eq(activities.shared, true) : undefined,
  );
}

async function listActivity(
  projectId: string,
  trackerId: string,
  sharedOnly: boolean,
) {
  return db
    .select({
      id: activities.id,
      ...activityFields,
      author: user.name,
      shared: activities.shared,
    })
    .from(activities)
    .innerJoin(trackers, eq(trackers.id, activities.trackerId))
    .leftJoin(user, eq(user.id, activities.authorId))
    .where(activityScope(projectId, trackerId, sharedOnly))
    .orderBy(...activityOrder);
}

async function summaryActivity(
  projectId: string,
  trackerId: string,
  through: string,
) {
  return db
    .select(activityFields)
    .from(activities)
    .innerJoin(trackers, eq(trackers.id, activities.trackerId))
    .where(
      and(
        activityScope(projectId, trackerId, true),
        lte(activities.occurredOn, through),
      ),
    )
    .orderBy(...activityOrder)
    .limit(10);
}

async function addActivity(activity: typeof activities.$inferInsert) {
  await db.insert(activities).values(activity);
}

async function shareActivity(input: z.infer<typeof shareLocalActivitySchema>) {
  const [updated] = await db
    .update(activities)
    .set({ shared: input.shared })
    .where(
      and(
        eq(activities.trackerId, input.trackerId),
        eq(activities.id, input.activityId),
      ),
    )
    .returning({ id: activities.id });
  return updated;
}

export const LocalProfileRepository = {
  saveProfile,
  latestProfiles,
  history,
  listActivity,
  summaryActivity,
  addActivity,
  shareActivity,
};
