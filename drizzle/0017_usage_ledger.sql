CREATE TABLE `owner_usage` (
	`owner_id` text NOT NULL,
	`day` text NOT NULL,
	`meter` text NOT NULL,
	`quantity` integer NOT NULL,
	PRIMARY KEY(`owner_id`, `day`, `meter`)
);
--> statement-breakpoint
CREATE TABLE `usage_meter` (
	`space_id` text NOT NULL,
	`day` text NOT NULL,
	`meter` text NOT NULL,
	`quantity` integer NOT NULL,
	PRIMARY KEY(`space_id`, `day`, `meter`)
);
--> statement-breakpoint
CREATE TABLE `usage_rollup` (
	`day` text PRIMARY KEY NOT NULL,
	`rolled_at` integer NOT NULL
);
