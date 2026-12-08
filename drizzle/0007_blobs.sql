CREATE TABLE `blob` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`kind` text NOT NULL,
	`mime` text NOT NULL,
	`bytes` integer NOT NULL,
	`width` integer,
	`height` integer,
	`duration_ms` integer,
	`taken_at` integer,
	`sha256` text NOT NULL,
	`uploaded_by` text NOT NULL,
	`uploaded_via` text NOT NULL,
	`created_at` integer NOT NULL,
	`ready_at` integer,
	FOREIGN KEY (`space_id`) REFERENCES `space`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `blob_space_created_idx` ON `blob` (`space_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `blob_space_sha_idx` ON `blob` (`space_id`,`sha256`);--> statement-breakpoint
CREATE INDEX `blob_uploader_created_idx` ON `blob` (`uploaded_by`,`created_at`);--> statement-breakpoint
CREATE TABLE `blob_purge` (
	`space_id` text PRIMARY KEY NOT NULL,
	`requested_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `blob_ref` (
	`blob_id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`ref_type` text NOT NULL,
	`ref_id` text NOT NULL,
	`attached_at` integer NOT NULL,
	`released_at` integer,
	FOREIGN KEY (`blob_id`) REFERENCES `blob`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `blob_ref_record_idx` ON `blob_ref` (`space_id`,`ref_type`,`ref_id`);--> statement-breakpoint
CREATE INDEX `blob_ref_released_idx` ON `blob_ref` (`released_at`);