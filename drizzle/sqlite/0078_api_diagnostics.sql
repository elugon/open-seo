CREATE TABLE `ai_web_evidence` (
	`observation_id` text NOT NULL,
	`kind` text NOT NULL,
	`position` integer NOT NULL,
	`value` text NOT NULL,
	`title` text,
	FOREIGN KEY (`observation_id`) REFERENCES `ai_observations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_web_evidence_position_idx` ON `ai_web_evidence` (`observation_id`,`kind`,`position`);--> statement-breakpoint
ALTER TABLE `ai_followup_operations` ADD `charge_usd_exact` text;--> statement-breakpoint
ALTER TABLE `ai_followup_operations` ADD `native_search_used` integer;--> statement-breakpoint
ALTER TABLE `ai_followup_operations` ADD `observed_search_country` text;--> statement-breakpoint
ALTER TABLE `ai_followups` ADD `openai_api_pricing_json` text;--> statement-breakpoint
ALTER TABLE `ai_observations` ADD `search_results_status` text;--> statement-breakpoint
ALTER TABLE `ai_observations` ADD `fan_out_queries_status` text;--> statement-breakpoint
ALTER TABLE `ai_trackers` ADD `openai_api_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_trackers` ADD `openai_api_max_cost_micros` integer;