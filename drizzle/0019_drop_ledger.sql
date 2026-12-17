-- Ledger spaces are no longer served: delete them and their data. The tombstones let the cron sweep
-- delete their files (receipts) from R2; the rest cascades from `space`.
INSERT OR IGNORE INTO `blob_purge` (`space_id`, `requested_at`) SELECT `id`, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM `space` WHERE `type` = 'ledger';--> statement-breakpoint
DELETE FROM `space` WHERE `type` = 'ledger';--> statement-breakpoint
DROP TABLE `ledger_account`;--> statement-breakpoint
DROP TABLE `ledger_assertion`;--> statement-breakpoint
DROP TABLE `ledger_budget`;--> statement-breakpoint
DROP TABLE `ledger_line`;--> statement-breakpoint
DROP TABLE `ledger_recurring`;--> statement-breakpoint
DROP TABLE `ledger_txn`;