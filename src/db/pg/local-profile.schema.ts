import {
  index,
  boolean,
  integer,
  doublePrecision,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { user } from "./better-auth-schema";
import { localRankChecks, localRankTrackers } from "./local-seo.schema";
import { localActivityCategories } from "@/shared/local-profile";

// One independent profile result per check, even when every ranking point failed.
export const localProfileSnapshots = pgTable("local_profile_snapshots", {
  checkId: text("check_id")
    .primaryKey()
    .references(() => localRankChecks.id, { onDelete: "cascade" }),
  capturedAt: text("captured_at").notNull(),
  status: text("status", {
    enum: ["completed", "not_found", "failed"],
  }).notNull(),
  category: text("category"),
  rating: doublePrecision("rating"),
  reviews: integer("reviews"),
  photos: integer("photos"),
  oneStar: integer("one_star"),
  twoStars: integer("two_stars"),
  threeStars: integer("three_stars"),
  fourStars: integer("four_stars"),
  fiveStars: integer("five_stars"),
  website: text("website"),
  phone: text("phone"),
});

export const localProfileCategories = pgTable(
  "local_profile_categories",
  {
    checkId: text("check_id")
      .notNull()
      .references(() => localProfileSnapshots.checkId, { onDelete: "cascade" }),
    category: text("category").notNull(),
  },
  (t) => [
    uniqueIndex("local_profile_categories_check_idx").on(t.checkId, t.category),
  ],
);

export const localProfileHours = pgTable(
  "local_profile_hours",
  {
    checkId: text("check_id")
      .notNull()
      .references(() => localProfileSnapshots.checkId, { onDelete: "cascade" }),
    weekday: integer("weekday").notNull(),
    slot: integer("slot").notNull(),
    // An explicit day without opening periods means closed. Unknown days have no row.
    opens: text("opens"),
    closes: text("closes"),
  },
  (t) => [
    uniqueIndex("local_profile_hours_check_idx").on(
      t.checkId,
      t.weekday,
      t.slot,
    ),
  ],
);

export const localActivities = pgTable(
  "local_activities",
  {
    id: text("id").primaryKey(),
    trackerId: text("tracker_id")
      .notNull()
      .references(() => localRankTrackers.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull(),
    occurredOn: text("occurred_on").notNull(),
    category: text("category", { enum: localActivityCategories }).notNull(),
    description: text("description").notNull(),
    shared: boolean("shared").notNull().default(false),
  },
  (t) => [
    index("local_activities_tracker_date_idx").on(
      t.trackerId,
      t.occurredOn,
      t.createdAt,
    ),
    index("local_activities_author_idx").on(t.authorId),
  ],
);
