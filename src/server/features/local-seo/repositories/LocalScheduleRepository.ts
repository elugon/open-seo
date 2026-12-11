import { and, asc, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { db } from "@/db";
import {
  localRankSchedules as schedules,
  localRankOccurrences as occurrences,
  localRankTrackers as trackers,
  projects,
} from "@/db/schema";
import { AppError } from "@/server/lib/errors";

type Schedule = typeof schedules.$inferSelect;
type Occurrence = typeof occurrences.$inferSelect;

function forOffice(tx: typeof db, projectId: string, trackerId: string) {
  return and(
    eq(schedules.trackerId, trackerId),
    inArray(
      schedules.trackerId,
      tx
        .select({ id: trackers.id })
        .from(trackers)
        .where(eq(trackers.projectId, projectId)),
    ),
  );
}

async function get(projectId: string, trackerId: string) {
  const [schedule] = await db
    .select()
    .from(schedules)
    .where(forOffice(db, projectId, trackerId));
  return schedule ?? null;
}

function available(now: string) {
  return or(isNull(schedules.leasedUntil), lte(schedules.leasedUntil, now));
}

async function save(
  input: Pick<
    Schedule,
    "trackerId" | "timeZone" | "localTime" | "nextCheckAt" | "maxCostCredits"
  >,
) {
  const row = {
    ...input,
    revision: crypto.randomUUID(),
    leasedUntil: null,
    lastSkipReason: null,
  };
  // The service resolves the project and active office before this write.
  const [saved] = await db
    .insert(schedules)
    .values(row)
    .onConflictDoUpdate({
      target: schedules.trackerId,
      set: row,
      setWhere: available(new Date().toISOString()),
    })
    .returning();
  if (!saved) throw new AppError("CONFLICT");
}

function pauseStatement(tx: typeof db, projectId: string, trackerId: string) {
  return tx
    .update(schedules)
    .set({
      nextCheckAt: null,
      leasedUntil: null,
      lastSkipReason: null,
      revision: crypto.randomUUID(),
    })
    .where(forOffice(tx, projectId, trackerId));
}

async function pause(projectId: string, trackerId: string) {
  await pauseStatement(db, projectId, trackerId);
}

async function due(now: string) {
  return db
    .select({
      schedule: schedules,
      projectId: trackers.projectId,
      organizationId: projects.organizationId,
    })
    .from(schedules)
    .innerJoin(trackers, eq(trackers.id, schedules.trackerId))
    .innerJoin(projects, eq(projects.id, trackers.projectId))
    .where(
      and(
        lte(schedules.nextCheckAt, now),
        available(now),
        isNull(trackers.archivedAt),
        isNull(projects.archivedAt),
      ),
    )
    .orderBy(asc(schedules.nextCheckAt), asc(schedules.trackerId))
    .limit(50);
}

async function isCurrent(
  projectId: string,
  trackerId: string,
  revision: string,
) {
  const [active] = await db
    .select({ id: schedules.trackerId })
    .from(schedules)
    .innerJoin(trackers, eq(trackers.id, schedules.trackerId))
    .innerJoin(projects, eq(projects.id, trackers.projectId))
    .where(
      and(
        eq(trackers.projectId, projectId),
        eq(schedules.trackerId, trackerId),
        eq(schedules.revision, revision),
        isNull(trackers.archivedAt),
        isNull(projects.archivedAt),
      ),
    );
  return !!active;
}

async function reserve(schedule: Schedule, now: string) {
  const { trackerId, nextCheckAt: scheduledFor } = schedule;
  if (!scheduledFor) return null;
  const revision = crypto.randomUUID();
  const [lease] = await db
    .update(schedules)
    .set({
      revision,
      leasedUntil: new Date(Date.parse(now) + 10 * 60_000).toISOString(),
    })
    .where(
      and(
        eq(schedules.trackerId, trackerId),
        eq(schedules.revision, schedule.revision),
        eq(schedules.nextCheckAt, scheduledFor),
        available(now),
      ),
    )
    .returning({ revision: schedules.revision });
  if (!lease) return null;
  await db
    .insert(occurrences)
    .values({
      id: crypto.randomUUID(),
      trackerId,
      scheduledFor,
      outcome: "reserved",
    })
    .onConflictDoNothing({
      target: [occurrences.trackerId, occurrences.scheduledFor],
    });
  const [occurrence] = await db
    .select()
    .from(occurrences)
    .where(
      and(
        eq(occurrences.trackerId, trackerId),
        eq(occurrences.scheduledFor, scheduledFor),
      ),
    );
  return { occurrence, revision };
}

// A late completion must never re-enable a paused or replaced schedule.
// Persist the slot outcome first so recovery after a crash cannot bill again.
async function finish(
  lease: { occurrence: Occurrence; revision: string },
  nextCheckAt: string | null,
  outcome: Occurrence["outcome"],
  reason: string | null,
) {
  const { occurrence, revision } = lease;
  if (outcome !== "reserved") {
    await db
      .update(occurrences)
      .set({ outcome, reason })
      .where(
        and(
          eq(occurrences.id, occurrence.id),
          eq(occurrences.outcome, "reserved"),
        ),
      );
  }
  await db
    .update(schedules)
    .set({
      nextCheckAt,
      leasedUntil: null,
      lastSkipReason: reason,
      revision: crypto.randomUUID(),
    })
    .where(
      and(
        eq(schedules.trackerId, occurrence.trackerId),
        eq(schedules.revision, revision),
      ),
    );
}

export const LocalScheduleRepository = {
  get,
  save,
  pause,
  pauseStatement,
  due,
  isCurrent,
  reserve,
  finish,
};
