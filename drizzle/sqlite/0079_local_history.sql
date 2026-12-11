CREATE TABLE `local_rank_configs` (
	`check_id` text PRIMARY KEY NOT NULL,
	`latitude` real NOT NULL,
	`longitude` real NOT NULL,
	`grid_size` integer NOT NULL,
	`spacing_km` real NOT NULL,
	`zoom` integer NOT NULL,
	`language_code` text NOT NULL,
	`device` text NOT NULL,
	`depth` integer NOT NULL,
	FOREIGN KEY (`check_id`) REFERENCES `local_rank_checks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `local_rank_rivals` (
	`tracker_id` text NOT NULL,
	`identity` text NOT NULL,
	FOREIGN KEY (`tracker_id`) REFERENCES `local_rank_trackers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_rank_rival_identity_idx` ON `local_rank_rivals` (`tracker_id`,`identity`);--> statement-breakpoint
CREATE TABLE `local_rank_occurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`tracker_id` text NOT NULL,
	`scheduled_for` text NOT NULL,
	`outcome` text NOT NULL,
	`reason` text,
	FOREIGN KEY (`tracker_id`) REFERENCES `local_rank_schedules`(`tracker_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_occurrence_slot_idx` ON `local_rank_occurrences` (`tracker_id`,`scheduled_for`);--> statement-breakpoint
CREATE TABLE `local_rank_schedules` (
	`tracker_id` text PRIMARY KEY NOT NULL,
	`time_zone` text NOT NULL,
	`local_time` text NOT NULL,
	`max_cost_credits` integer NOT NULL,
	`next_check_at` text,
	`revision` text NOT NULL,
	`leased_until` text,
	`last_skip_reason` text,
	FOREIGN KEY (`tracker_id`) REFERENCES `local_rank_trackers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `local_schedule_due_idx` ON `local_rank_schedules` (`next_check_at`,`tracker_id`);--> statement-breakpoint
CREATE TABLE `local_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`tracker_id` text NOT NULL,
	`author_id` text,
	`created_at` text NOT NULL,
	`occurred_on` text NOT NULL,
	`category` text NOT NULL,
	`description` text NOT NULL,
	`shared` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`tracker_id`) REFERENCES `local_rank_trackers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `local_activities_tracker_date_idx` ON `local_activities` (`tracker_id`,`occurred_on`,`created_at`);--> statement-breakpoint
CREATE INDEX `local_activities_author_idx` ON `local_activities` (`author_id`);--> statement-breakpoint
CREATE TABLE `local_profile_categories` (
	`check_id` text NOT NULL,
	`category` text NOT NULL,
	FOREIGN KEY (`check_id`) REFERENCES `local_profile_snapshots`(`check_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_profile_categories_check_idx` ON `local_profile_categories` (`check_id`,`category`);--> statement-breakpoint
CREATE TABLE `local_profile_hours` (
	`check_id` text NOT NULL,
	`weekday` integer NOT NULL,
	`slot` integer NOT NULL,
	`opens` text,
	`closes` text,
	FOREIGN KEY (`check_id`) REFERENCES `local_profile_snapshots`(`check_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_profile_hours_check_idx` ON `local_profile_hours` (`check_id`,`weekday`,`slot`);--> statement-breakpoint
CREATE TABLE `local_profile_snapshots` (
	`check_id` text PRIMARY KEY NOT NULL,
	`captured_at` text NOT NULL,
	`status` text NOT NULL,
	`category` text,
	`rating` real,
	`reviews` integer,
	`photos` integer,
	`one_star` integer,
	`two_stars` integer,
	`three_stars` integer,
	`four_stars` integer,
	`five_stars` integer,
	`website` text,
	`phone` text,
	FOREIGN KEY (`check_id`) REFERENCES `local_rank_checks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `local_rank_trackers` ADD `alias` text;--> statement-breakpoint
ALTER TABLE `local_rank_trackers` ADD `archived_at` text;--> statement-breakpoint
CREATE INDEX `local_checks_history_idx` ON `local_rank_checks` (`project_id`,`tracker_id`,`created_at`,`id`);