/** SQL string literal and identifier. */
const q = (text) => `'${String(text).replaceAll("'", "''")}'`;
const name = (text) => `"${String(text).replaceAll('"', '""')}"`;

/** Every text column of our own tables. Read from the database, so a new table can't be forgotten. */
export const TEXT_COLUMNS = `SELECT m.name AS "table", p.name AS "column" FROM sqlite_master m JOIN pragma_table_info(m.name) p
  WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite~_%' ESCAPE '~' AND m.name NOT LIKE '~_cf~_%' ESCAPE '~' AND m.name <> 'd1_migrations'
    AND upper(p.type) = 'TEXT' ORDER BY m.name, p.cid`;

/** Rows that mention the id, one query per column. */
export const countStatements = (columns, id) =>
  columns.map((c) => `SELECT ${q(`${c.table}.${c.column}`)} AS place, count(*) AS n FROM ${name(c.table)} WHERE instr(${name(c.column)}, ${q(id)}) > 0`);

/**
 * Replaces the id wherever it appears, inside JSON and ids like `starter:<id>` too. Ids are UUIDs,
 * so nothing else can match. Run as one batch: foreign keys are checked at its end.
 */
export const rewriteStatements = (columns, from, to) => [
  "PRAGMA defer_foreign_keys = on",
  ...columns.map((c) => `UPDATE ${name(c.table)} SET ${name(c.column)} = replace(${name(c.column)}, ${q(from)}, ${q(to)}) WHERE instr(${name(c.column)}, ${q(from)}) > 0`),
];
