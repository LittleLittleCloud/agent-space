CREATE TABLE `reminder` (
	`space_id` text NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`due_at` integer NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`url` text NOT NULL,
	`sent_at` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`space_id`, `key`),
	FOREIGN KEY (`space_id`) REFERENCES `space`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `reminder_outbox_idx` ON `reminder` (`sent_at`,`due_at`);--> statement-breakpoint
ALTER TABLE `notification_pref` ADD `reminder_kinds` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `space` ADD `reminders_swept_at` integer;