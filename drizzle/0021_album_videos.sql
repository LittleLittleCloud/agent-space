ALTER TABLE `feeding_photo` ADD `media` text DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE `feeding_photo` ADD `poster_blob_id` text;--> statement-breakpoint
ALTER TABLE `feeding_photo` ADD `duration_ms` integer;