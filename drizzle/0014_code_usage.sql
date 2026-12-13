CREATE TABLE `code_usage` (
	`space_id` text NOT NULL,
	`day` text NOT NULL,
	`runs` integer NOT NULL,
	`failures` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	PRIMARY KEY(`space_id`, `day`)
);
