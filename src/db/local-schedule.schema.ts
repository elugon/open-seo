import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { localRankTrackers } from "./local-seo.schema";

export const localRankSchedules = sqliteTable(
  "local_rank_schedules",
  {
    trackerId: text("tracker_id")
      .primaryKey()
      .references(() => localRankTrackers.id, { onDelete: "cascade" }),
    timeZone: text("time_zone").notNull(),
    localTime: text("local_time").notNull(),
    maxCostCredits: integer("max_cost_credits").notNull(),
    nextCheckAt: text("next_check_at"),
    revision: text("revision").notNull(),
    leasedUntil: text("leased_until"),
    lastSkipReason: text("last_skip_reason"),
  },
  (t) => [index("local_schedule_due_idx").on(t.nextCheckAt, t.trackerId)],
);

// The occurrence ID doubles as the workflow request ID, even after a crash.
export const localRankOccurrences = sqliteTable(
  "local_rank_occurrences",
  {
    id: text("id").primaryKey(),
    trackerId: text("tracker_id")
      .notNull()
      .references(() => localRankSchedules.trackerId, { onDelete: "cascade" }),
    scheduledFor: text("scheduled_for").notNull(),
    outcome: text("outcome", {
      enum: ["reserved", "submitted", "missed", "paused"],
    }).notNull(),
    reason: text("reason"),
  },
  (t) => [
    uniqueIndex("local_occurrence_slot_idx").on(t.trackerId, t.scheduledFor),
  ],
);
