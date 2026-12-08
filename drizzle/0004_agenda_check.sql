CREATE TABLE `feeding_agenda_check` (
	`space_id` text NOT NULL,
	`item_key` text NOT NULL,
	`period` text NOT NULL,
	`checked_by` text NOT NULL,
	`via` text NOT NULL,
	`note` text,
	`happened_on` text,
	`at` integer NOT NULL,
	`deleted_at` integer,
	PRIMARY KEY(`space_id`, `item_key`, `period`)
);
