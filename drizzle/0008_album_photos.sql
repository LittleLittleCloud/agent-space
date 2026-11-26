CREATE TABLE `feeding_photo` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`blob_id` text NOT NULL,
	`taken_at` integer NOT NULL,
	`caption` text,
	`milestone_key` text,
	`created_by` text NOT NULL,
	`created_via` text NOT NULL,
	`recorded_at` integer NOT NULL,
	`updated_at` integer,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `feeding_photo_space_taken_idx` ON `feeding_photo` (`space_id`,`taken_at`);--> statement-breakpoint
CREATE INDEX `feeding_photo_space_milestone_idx` ON `feeding_photo` (`space_id`,`milestone_key`);