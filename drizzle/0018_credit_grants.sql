CREATE TABLE `credit_grant` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`reason` text NOT NULL,
	`granted_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `credit_grant_user_idx` ON `credit_grant` (`user_id`);--> statement-breakpoint
-- Everyone who signed up before grants existed had the $2 starter credit: keep it as a row.
INSERT OR IGNORE INTO `credit_grant` (`id`, `user_id`, `amount_cents`, `reason`, `granted_by`, `created_at`)
SELECT 'starter:' || `id`, `id`, 200, 'starter', 'system', CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM `user`;
