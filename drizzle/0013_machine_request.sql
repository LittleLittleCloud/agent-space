CREATE TABLE `machine_request` (
	`id` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`token_hash` text NOT NULL,
	`host_info` text NOT NULL,
	`expires_at` integer NOT NULL,
	`machine_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_request_code_hash_unique` ON `machine_request` (`code_hash`);