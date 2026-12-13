CREATE TABLE `app_schedule` (
	`space_id` text NOT NULL,
	`action` text NOT NULL,
	`schedule` text NOT NULL,
	`next_run_at` integer,
	`last_due_at` integer,
	`last_run_at` integer,
	`last_error` text,
	`failures` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`space_id`, `action`)
);
--> statement-breakpoint
CREATE INDEX `app_schedule_next_idx` ON `app_schedule` (`next_run_at`);--> statement-breakpoint
ALTER TABLE `code_usage` ADD `scheduled_runs` integer DEFAULT 0 NOT NULL;