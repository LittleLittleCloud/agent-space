import { StateHost } from "../../platform/code-runner";

const KB = 1024;

export const APP_LIMITS = {
  pageBytes: 512 * KB,
  stateBytes: 10 * KB * KB,
  valueBytes: 64 * KB,
  keyChars: 256,
  /** Keys one action may write. */
  writesPerAction: 1000,
  listDefault: 100,
  listMax: 1000,
  /** Keys its actions may change per UTC day: what keeps a runaway app's database bill small. */
  writesPerDay: 50_000,
  /** Calls and publishes per app and UTC day. */
  runsPerDay: 2000,
  /** Requests its actions may make per UTC day. */
  fetchesPerDay: 10_000,
} as const;

export type StateRow = { key: string; json: string };

const sizeOf = (text: string) => new TextEncoder().encode(text).length;

/**
 * ctx.state of one action call. Reads go to the stored state with this call's
 * own writes on top; writes stay in memory until the caller applies them. The
 * code on the other side is untrusted, so every argument is checked here.
 */
export class StateBuffer extends StateHost {
  readonly #sql: SqlStorage;
  /** null = deleted. */
  readonly #writes = new Map<string, string | null>();
  #bytes = 0;
  #closed = false;

  constructor(sql: SqlStorage) {
    super();
    this.#sql = sql;
  }

  #check(key: unknown): string {
    if (this.#closed) throw new Error("ctx.state: this action has already ended");
    if (typeof key !== "string" || !key || key.length > APP_LIMITS.keyChars) throw new Error(`ctx.state: a key is a string of 1–${APP_LIMITS.keyChars} characters`);
    return key;
  }

  #stored(key: string): string | null {
    return this.#sql.exec<{ value: string }>("SELECT value FROM state WHERE key = ?", key).toArray()[0]?.value ?? null;
  }

  #write(key: string, json: string | null) {
    if (!this.#writes.has(key) && this.#writes.size >= APP_LIMITS.writesPerAction) throw new Error(`ctx.state: one action may write at most ${APP_LIMITS.writesPerAction} keys`);
    const bytes = this.#bytes + (json?.length ?? 0) - (this.#writes.get(key)?.length ?? 0);
    if (bytes > APP_LIMITS.stateBytes) throw new Error(`ctx.state: one action may write at most ${APP_LIMITS.stateBytes / KB / KB} MB`);
    this.#bytes = bytes;
    this.#writes.set(key, json);
  }

  get(key: string): string | null {
    this.#check(key);
    const own = this.#writes.get(key);
    return own === undefined ? this.#stored(key) : own;
  }

  set(key: string, json: string) {
    this.#check(key);
    if (typeof json !== "string") throw new Error("ctx.state.set: the value is not JSON");
    if (sizeOf(json) > APP_LIMITS.valueBytes) throw new Error(`ctx.state.set: the value of "${key}" is larger than ${APP_LIMITS.valueBytes / KB} KB; split it, e.g. one key per item`);
    JSON.parse(json);
    this.#write(key, json);
  }

  delete(key: string) {
    this.#write(this.#check(key), null);
  }

  /** Keys that start with `prefix`, sorted. */
  list(prefix: string, limit: number | null): StateRow[] {
    if (prefix !== "") this.#check(prefix);
    else if (this.#closed) throw new Error("ctx.state: this action has already ended");
    const max = limit ?? APP_LIMITS.listDefault;
    if (!Number.isInteger(max) || max < 1 || max > APP_LIMITS.listMax) throw new Error(`ctx.state.list: limit must be 1–${APP_LIMITS.listMax}`);
    const rows = new Map(
      // Enough rows that the page is still full after this call's own deletes.
      this.#sql
        .exec<{ key: string; value: string }>("SELECT key, value FROM state WHERE key >= ?1 AND substr(key, 1, length(?1)) = ?1 ORDER BY key LIMIT ?2", prefix, max + this.#writes.size)
        .toArray()
        .map((row) => [row.key, row.value]),
    );
    for (const [key, json] of this.#writes) {
      if (!key.startsWith(prefix)) continue;
      if (json === null) rows.delete(key);
      else rows.set(key, json);
    }
    return [...rows]
      .map(([key, json]) => ({ key, json }))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .slice(0, max);
  }

  close() {
    this.#closed = true;
  }

  /** Writes what changed to storage. Call inside a transaction. */
  apply(userId: string, at: number): { changed: number; bytesDelta: number } {
    let changed = 0;
    let bytesDelta = 0;
    for (const [key, json] of this.#writes) {
      const before = this.#stored(key);
      if (before === json) continue;
      changed++;
      if (before !== null) bytesDelta -= sizeOf(key) + sizeOf(before);
      if (json === null) {
        this.#sql.exec("DELETE FROM state WHERE key = ?", key);
      } else {
        bytesDelta += sizeOf(key) + sizeOf(json);
        this.#sql.exec(
          "INSERT INTO state (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
          key, json, userId, at,
        );
      }
    }
    return { changed, bytesDelta };
  }
}
