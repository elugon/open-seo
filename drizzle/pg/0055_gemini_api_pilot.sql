ALTER TABLE "ai_followup_operations" ADD COLUMN "context_json" text;--> statement-breakpoint
ALTER TABLE "ai_followups" ADD COLUMN "gemini_api_pricing_json" text;--> statement-breakpoint
ALTER TABLE "ai_followups" ADD COLUMN "original_model" text;--> statement-breakpoint
ALTER TABLE "ai_followups" ADD COLUMN "original_model_provider" text;--> statement-breakpoint
ALTER TABLE "ai_followups" ADD COLUMN "followup_model" text;--> statement-breakpoint
ALTER TABLE "ai_followups" ADD COLUMN "followup_model_provider" text;--> statement-breakpoint
ALTER TABLE "ai_followups" ADD COLUMN "model_verification" text;--> statement-breakpoint
ALTER TABLE "ai_trackers" ADD COLUMN "gemini_api_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_trackers" ADD COLUMN "gemini_api_max_cost_micros" integer;