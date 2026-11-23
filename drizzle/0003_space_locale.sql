ALTER TABLE `space` ADD `locale` text DEFAULT 'zh-CN' NOT NULL;--> statement-breakpoint
-- Feeding spaces kept their language in settings.locale; move it to the platform column.
UPDATE `space` SET `locale` = json_extract(`settings`, '$.locale') WHERE json_extract(`settings`, '$.locale') IN ('zh-CN', 'en');
--> statement-breakpoint
UPDATE `space` SET `settings` = json_remove(`settings`, '$.locale') WHERE json_extract(`settings`, '$.locale') IS NOT NULL;
