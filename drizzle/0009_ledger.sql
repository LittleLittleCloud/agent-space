CREATE TABLE `ledger_account` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`parent_id` text,
	`type` text NOT NULL,
	`name` text NOT NULL,
	`currency` text NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`note` text,
	`archived_at` integer,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer
);
--> statement-breakpoint
CREATE INDEX `ledger_account_space_idx` ON `ledger_account` (`space_id`,`type`);--> statement-breakpoint
CREATE TABLE `ledger_line` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`txn_id` text NOT NULL,
	`idx` integer NOT NULL,
	`account_id` text NOT NULL,
	`amount` integer NOT NULL,
	`currency` text NOT NULL,
	`base_amount` integer NOT NULL,
	`memo` text
);
--> statement-breakpoint
CREATE INDEX `ledger_line_account_idx` ON `ledger_line` (`space_id`,`account_id`);--> statement-breakpoint
CREATE INDEX `ledger_line_txn_idx` ON `ledger_line` (`txn_id`);--> statement-breakpoint
CREATE TABLE `ledger_txn` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`time` text,
	`payee` text,
	`description` text,
	`note` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`import_key` text,
	`created_by` text NOT NULL,
	`created_via` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_by` text,
	`updated_at` integer,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `ledger_txn_space_date_idx` ON `ledger_txn` (`space_id`,`date`);--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_txn_import_key_idx` ON `ledger_txn` (`space_id`,`import_key`) WHERE import_key IS NOT NULL;