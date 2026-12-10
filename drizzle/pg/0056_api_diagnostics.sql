CREATE TABLE "ai_web_evidence" (
	"observation_id" text NOT NULL,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	"value" text NOT NULL,
	"title" text
);
--> statement-breakpoint
ALTER TABLE "ai_followup_operations" ADD COLUMN "charge_usd_exact" text;--> statement-breakpoint
ALTER TABLE "ai_followup_operations" ADD COLUMN "native_search_used" boolean;--> statement-breakpoint
ALTER TABLE "ai_followup_operations" ADD COLUMN "observed_search_country" text;--> statement-breakpoint
ALTER TABLE "ai_followups" ADD COLUMN "openai_api_pricing_json" text;--> statement-breakpoint
ALTER TABLE "ai_observations" ADD COLUMN "search_results_status" text;--> statement-breakpoint
ALTER TABLE "ai_observations" ADD COLUMN "fan_out_queries_status" text;--> statement-breakpoint
ALTER TABLE "ai_trackers" ADD COLUMN "openai_api_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_trackers" ADD COLUMN "openai_api_max_cost_micros" integer;--> statement-breakpoint
ALTER TABLE "ai_web_evidence" ADD CONSTRAINT "ai_web_evidence_observation_id_ai_observations_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."ai_observations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_web_evidence_position_idx" ON "ai_web_evidence" USING btree ("observation_id","kind","position");