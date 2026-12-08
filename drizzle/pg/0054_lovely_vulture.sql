CREATE TABLE "ai_followup_operations" (
	"observation_id" text NOT NULL,
	"step" integer NOT NULL,
	"receipt" text,
	"continuation_token" text,
	"started_at" text NOT NULL,
	"finalized_at" text,
	"units" integer,
	"charge_micros" integer
);
--> statement-breakpoint
CREATE TABLE "ai_followup_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"observation_id" text NOT NULL,
	"url" text NOT NULL,
	"domain" text NOT NULL,
	"title" text,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_followups" (
	"observation_id" text PRIMARY KEY NOT NULL,
	"prompt" text NOT NULL,
	"version" integer NOT NULL,
	"brand_name" text NOT NULL,
	"brand_domain" text NOT NULL,
	"price_micros" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"answer_markdown" text,
	"collected_at" text,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "ai_observations" ADD COLUMN "methodology" text;--> statement-breakpoint
ALTER TABLE "ai_trackers" ADD COLUMN "followups_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_trackers" ADD COLUMN "followups_max_cost_micros" integer;--> statement-breakpoint
ALTER TABLE "ai_followup_operations" ADD CONSTRAINT "ai_followup_operations_observation_id_ai_followups_observation_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."ai_followups"("observation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_followup_sources" ADD CONSTRAINT "ai_followup_sources_observation_id_ai_followups_observation_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."ai_followups"("observation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_followups" ADD CONSTRAINT "ai_followups_observation_id_ai_observations_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."ai_observations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_followup_operations_slot_idx" ON "ai_followup_operations" USING btree ("observation_id","step");--> statement-breakpoint
CREATE INDEX "ai_followup_sources_observation_idx" ON "ai_followup_sources" USING btree ("observation_id");