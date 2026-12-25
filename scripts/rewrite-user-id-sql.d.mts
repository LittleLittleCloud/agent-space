type Column = { table: string; column: string };
export const TEXT_COLUMNS: string;
export function countStatements(columns: Column[], id: string): string[];
export function rewriteStatements(columns: Column[], from: string, to: string): string[];
