CREATE TABLE `feeding_custom_item` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`text` text NOT NULL,
	`date` text NOT NULL,
	`time` text,
	`repeat` text DEFAULT 'none' NOT NULL,
	`until` text,
	`created_by` text NOT NULL,
	`created_via` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `feeding_custom_item_space_date_idx` ON `feeding_custom_item` (`space_id`,`date`);