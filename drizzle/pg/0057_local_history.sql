CREATE TABLE "local_rank_configs" (
	"check_id" text PRIMARY KEY NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"grid_size" integer NOT NULL,
	"spacing_km" double precision NOT NULL,
	"zoom" integer NOT NULL,
	"language_code" text NOT NULL,
	"device" text NOT NULL,
	"depth" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "local_rank_rivals" (
	"tracker_id" text NOT NULL,
	"identity" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "local_rank_occurrences" (
	"id" text PRIMARY KEY NOT NULL,
	"tracker_id" text NOT NULL,
	"scheduled_for" text NOT NULL,
	"outcome" text NOT NULL,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "local_rank_schedules" (
	"tracker_id" text PRIMARY KEY NOT NULL,
	"time_zone" text NOT NULL,
	"local_time" text NOT NULL,
	"max_cost_credits" integer NOT NULL,
	"next_check_at" text,
	"revision" text NOT NULL,
	"leased_until" text,
	"last_skip_reason" text
);
--> statement-breakpoint
CREATE TABLE "local_activities" (
	"id" text PRIMARY KEY NOT NULL,
	"tracker_id" text NOT NULL,
	"author_id" text,
	"created_at" text NOT NULL,
	"occurred_on" text NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"shared" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "local_profile_categories" (
	"check_id" text NOT NULL,
	"category" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "local_profile_hours" (
	"check_id" text NOT NULL,
	"weekday" integer NOT NULL,
	"slot" integer NOT NULL,
	"opens" text,
	"closes" text
);
--> statement-breakpoint
CREATE TABLE "local_profile_snapshots" (
	"check_id" text PRIMARY KEY NOT NULL,
	"captured_at" text NOT NULL,
	"status" text NOT NULL,
	"category" text,
	"rating" double precision,
	"reviews" integer,
	"photos" integer,
	"one_star" integer,
	"two_stars" integer,
	"three_stars" integer,
	"four_stars" integer,
	"five_stars" integer,
	"website" text,
	"phone" text
);
--> statement-breakpoint
ALTER TABLE "local_rank_trackers" ADD COLUMN "alias" text;--> statement-breakpoint
ALTER TABLE "local_rank_trackers" ADD COLUMN "archived_at" text;--> statement-breakpoint
ALTER TABLE "local_rank_configs" ADD CONSTRAINT "local_rank_configs_check_id_local_rank_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."local_rank_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_rank_rivals" ADD CONSTRAINT "local_rank_rivals_tracker_id_local_rank_trackers_id_fk" FOREIGN KEY ("tracker_id") REFERENCES "public"."local_rank_trackers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_rank_occurrences" ADD CONSTRAINT "local_rank_occurrences_tracker_id_local_rank_schedules_tracker_id_fk" FOREIGN KEY ("tracker_id") REFERENCES "public"."local_rank_schedules"("tracker_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_rank_schedules" ADD CONSTRAINT "local_rank_schedules_tracker_id_local_rank_trackers_id_fk" FOREIGN KEY ("tracker_id") REFERENCES "public"."local_rank_trackers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_activities" ADD CONSTRAINT "local_activities_tracker_id_local_rank_trackers_id_fk" FOREIGN KEY ("tracker_id") REFERENCES "public"."local_rank_trackers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_activities" ADD CONSTRAINT "local_activities_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_profile_categories" ADD CONSTRAINT "local_profile_categories_check_id_local_profile_snapshots_check_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."local_profile_snapshots"("check_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_profile_hours" ADD CONSTRAINT "local_profile_hours_check_id_local_profile_snapshots_check_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."local_profile_snapshots"("check_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_profile_snapshots" ADD CONSTRAINT "local_profile_snapshots_check_id_local_rank_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."local_rank_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "local_rank_rival_identity_idx" ON "local_rank_rivals" USING btree ("tracker_id","identity");--> statement-breakpoint
CREATE UNIQUE INDEX "local_occurrence_slot_idx" ON "local_rank_occurrences" USING btree ("tracker_id","scheduled_for");--> statement-breakpoint
CREATE INDEX "local_schedule_due_idx" ON "local_rank_schedules" USING btree ("next_check_at","tracker_id");--> statement-breakpoint
CREATE INDEX "local_activities_tracker_date_idx" ON "local_activities" USING btree ("tracker_id","occurred_on","created_at");--> statement-breakpoint
CREATE INDEX "local_activities_author_idx" ON "local_activities" USING btree ("author_id");--> statement-breakpoint
CREATE UNIQUE INDEX "local_profile_categories_check_idx" ON "local_profile_categories" USING btree ("check_id","category");--> statement-breakpoint
CREATE UNIQUE INDEX "local_profile_hours_check_idx" ON "local_profile_hours" USING btree ("check_id","weekday","slot");--> statement-breakpoint
CREATE INDEX "local_checks_history_idx" ON "local_rank_checks" USING btree ("project_id","tracker_id","created_at","id");