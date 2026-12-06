CREATE TABLE `ledger_budget` (
	`space_id` text NOT NULL,
	`account_id` text NOT NULL,
	`amount` integer NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`space_id`, `account_id`)
);
--> statement-breakpoint
CREATE TABLE `ledger_recurring` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`name` text NOT NULL,
	`template` text NOT NULL,
	`every` text NOT NULL,
	`next_date` text NOT NULL,
	`anchor_day` integer NOT NULL,
	`remind_days_before` integer DEFAULT 1 NOT NULL,
	`last_recorded_date` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `ledger_recurring_space_next_idx` ON `ledger_recurring` (`space_id`,`next_date`);