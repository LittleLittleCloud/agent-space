CREATE TABLE `space_connection` (
	`space_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`space_id`, `connection_id`),
	FOREIGN KEY (`space_id`) REFERENCES `space`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connection_id`) REFERENCES `user_connection`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `space_connection_connection_idx` ON `space_connection` (`connection_id`);--> statement-breakpoint
CREATE TABLE `user_connection` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`connector` text NOT NULL,
	`auth` text NOT NULL,
	`hosts` text NOT NULL,
	`account` text,
	`scopes` text,
	`secret` text NOT NULL,
	`secret_version` integer DEFAULT 1 NOT NULL,
	`expires_at` integer,
	`status` text DEFAULT 'ok' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_connection_name_idx` ON `user_connection` (`user_id`,`name`);