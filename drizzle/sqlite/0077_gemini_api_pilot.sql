ALTER TABLE `ai_followup_operations` ADD `context_json` text;--> statement-breakpoint
ALTER TABLE `ai_followups` ADD `gemini_api_pricing_json` text;--> statement-breakpoint
ALTER TABLE `ai_followups` ADD `original_model` text;--> statement-breakpoint
ALTER TABLE `ai_followups` ADD `original_model_provider` text;--> statement-breakpoint
ALTER TABLE `ai_followups` ADD `followup_model` text;--> statement-breakpoint
ALTER TABLE `ai_followups` ADD `followup_model_provider` text;--> statement-breakpoint
ALTER TABLE `ai_followups` ADD `model_verification` text;--> statement-breakpoint
ALTER TABLE `ai_trackers` ADD `gemini_api_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_trackers` ADD `gemini_api_max_cost_micros` integer;