CREATE TABLE `ai_followup_operations` (
	`observation_id` text NOT NULL,
	`step` integer NOT NULL,
	`receipt` text,
	`continuation_token` text,
	`started_at` text NOT NULL,
	`finalized_at` text,
	`units` integer,
	`charge_micros` integer,
	FOREIGN KEY (`observation_id`) REFERENCES `ai_followups`(`observation_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_followup_operations_slot_idx` ON `ai_followup_operations` (`observation_id`,`step`);--> statement-breakpoint
CREATE TABLE `ai_followup_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`observation_id` text NOT NULL,
	`url` text NOT NULL,
	`domain` text NOT NULL,
	`title` text,
	`position` integer NOT NULL,
	FOREIGN KEY (`observation_id`) REFERENCES `ai_followups`(`observation_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_followup_sources_observation_idx` ON `ai_followup_sources` (`observation_id`);--> statement-breakpoint
CREATE TABLE `ai_followups` (
	`observation_id` text PRIMARY KEY NOT NULL,
	`prompt` text NOT NULL,
	`version` integer NOT NULL,
	`brand_name` text NOT NULL,
	`brand_domain` text NOT NULL,
	`price_micros` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`answer_markdown` text,
	`collected_at` text,
	`error` text,
	FOREIGN KEY (`observation_id`) REFERENCES `ai_observations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `ai_observations` ADD `methodology` text;--> statement-breakpoint
ALTER TABLE `ai_trackers` ADD `followups_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_trackers` ADD `followups_max_cost_micros` integer;