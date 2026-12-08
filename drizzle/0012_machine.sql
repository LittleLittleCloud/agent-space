CREATE TABLE `machine` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`name` text NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`pairing_code_hash` text,
	`pairing_expires_at` integer,
	`secret_hash` text,
	`paired_at` integer,
	`host_info` text,
	`last_seen_at` integer,
	`revoked_at` integer,
	`created_by` text NOT NULL,
	`created_via` text NOT NULL,
	`recorded_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_pairing_code_hash_unique` ON `machine` (`pairing_code_hash`);--> statement-breakpoint
CREATE INDEX `machine_space_idx` ON `machine` (`space_id`);