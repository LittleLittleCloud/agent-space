import { DurableObject } from "cloudflare:workers";

import type { Env } from "../../env";
import { type CodeHandler, type CodeViewer, describeCode, runCode } from "../../platform/code-runner";
import { type ErrorCode, SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import { APP_LIMITS, StateBuffer, type StateRow } from "./state";

/** Errors cross the RPC boundary as values: a thrown SpaceError would arrive without its code. */
export type AppReply<T> = { ok: true; value: T } | { ok: false; error: { code: ErrorCode; message: string; details?: Record<string, unknown> } };

export type AppInfo = { version: number; updatedAt: number | null; actions: CodeHandler[]; stateSeq: number; runsToday: number };

const today = () => new Date().toISOString().slice(0, 10);

/**
 * One per app space (named by the space id). Holds the app's code and its
 * state, and runs its actions one at a time: each action sees what the last
 * one saved, and its writes are kept together or not at all. It trusts its
 * caller for membership; it checks an action's minRole itself, against the
 * same code it is about to run.
 */
export class AppSpaceDO extends DurableObject<Env> {
  private tail: Promise<unknown> = Promise.resolve();
  private ready = false;

  private get sql() {
    if (!this.ready) {
      const sql = this.ctx.storage.sql;
      sql.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID");
      // One row: the live code. version counts publishes.
      sql.exec("CREATE TABLE IF NOT EXISTS code (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, source TEXT NOT NULL, actions TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)");
      // seq: state changes so far. bytes: size of state. day, runs: today's calls.
      sql.exec("CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value) WITHOUT ROWID");
      this.ready = true;
    }
    return this.ctx.storage.sql;
  }

  private meta(name: "seq" | "bytes" | "runs"): number {
    return Number(this.sql.exec<{ value: number }>("SELECT value FROM meta WHERE name = ?", name).toArray()[0]?.value ?? 0);
  }

  private setMeta(name: string, value: number | string) {
    this.sql.exec("INSERT INTO meta (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value", name, value);
  }

  private runsToday(): number {
    const day = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE name = 'day'").toArray()[0]?.value;
    return day === today() ? this.meta("runs") : 0;
  }

  /** Counts a run against the day's limit before it starts, so failing code uses it up too. */
  private countRun() {
    const runs = this.runsToday();
    if (runs >= APP_LIMITS.runsPerDay) {
      throw new SpaceError("rate_limited", `This app has used its ${APP_LIMITS.runsPerDay} runs for today; the count restarts at 00:00 UTC.`);
    }
    this.setMeta("day", today());
    this.setMeta("runs", runs + 1);
  }

  private live() {
    const row = this.sql
      .exec<{ version: number; source: string; actions: string; updated_at: number }>("SELECT version, source, actions, updated_at FROM code")
      .toArray()[0];
    return row ? { version: row.version, source: row.source, actions: JSON.parse(row.actions) as CodeHandler[], updatedAt: row.updated_at } : null;
  }

  /**
   * Runs `work` after everything queued before it. Awaiting the Dynamic Worker
   * lets other events into this object, so input gates alone do not keep two
   * actions apart.
   */
  private async inTurn<T>(work: () => Promise<T> | T): Promise<AppReply<T>> {
    const turn = this.tail.then(work);
    this.tail = turn.catch(() => undefined);
    try {
      return { ok: true, value: await turn };
    } catch (error) {
      if (!(error instanceof SpaceError)) throw error;
      return { ok: false, error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } };
    }
  }

  info(): AppInfo {
    const live = this.live();
    return { version: live?.version ?? 0, updatedAt: live?.updatedAt ?? null, actions: live?.actions ?? [], stateSeq: this.meta("seq"), runsToday: this.runsToday() };
  }

  readCode(): { version: number; source: string } | null {
    const live = this.live();
    return live && { version: live.version, source: live.source };
  }

  /** Checks the code in the sandbox, then makes it live. `expectedVersion` refuses to overwrite a version the caller has not seen. */
  publish(spaceId: string, source: string, userId: string, expectedVersion: number | null) {
    return this.inTurn(async () => {
      const current = this.live()?.version ?? 0;
      if (expectedVersion !== null && expectedVersion !== current) {
        throw new SpaceError("conflict", `The live version is ${current}, not ${expectedVersion}. Read the file again and redo the change.`, { version: current });
      }
      this.countRun();
      const actions = await describeCode(this.env, spaceId, source);
      this.sql.exec("INSERT OR REPLACE INTO code (id, version, source, actions, updated_by, updated_at) VALUES (1, ?, ?, ?, ?, ?)", current + 1, source, JSON.stringify(actions), userId, Date.now());
      return { version: current + 1, actions };
    });
  }

  callAction(spaceId: string, name: string, input: Record<string, unknown>, viewer: CodeViewer) {
    return this.inTurn(async () => {
      const live = this.live();
      if (!live) throw new SpaceError("not_found", "This app has no code yet. Its owner publishes it with write_app_file.");
      const handler = live.actions.find((a) => a.name === name);
      if (!handler) {
        throw new SpaceError("not_found", `This app has no action "${name}".`, { actions: live.actions.filter((a) => hasRole(viewer.role, a.minRole)).map((a) => a.name) });
      }
      if (!hasRole(viewer.role, handler.minRole)) throw new SpaceError("forbidden", `Action ${name} requires the ${handler.minRole} role; you are ${viewer.role}.`);
      this.countRun();
      const buffer = new StateBuffer(this.sql);
      let result: unknown;
      try {
        result = await runCode(this.env, { spaceId, code: live.source, handler }, input, viewer, buffer);
      } finally {
        // Code that is still running after a timeout can no longer read or write.
        buffer.close();
      }
      const changed = this.commit(buffer, viewer.userId);
      return { result, changed, stateSeq: this.meta("seq") };
    });
  }

  /** Saves an action's writes in one transaction; returns how many keys really changed. */
  private commit(buffer: StateBuffer, userId: string): number {
    return this.ctx.storage.transactionSync(() => {
      const { changed, bytesDelta } = buffer.apply(userId, Date.now());
      if (!changed) return 0;
      const bytes = this.meta("bytes") + bytesDelta;
      // Throwing rolls the transaction back. Shrinking is always allowed.
      if (bytes > APP_LIMITS.stateBytes && bytesDelta > 0) {
        throw new SpaceError("quota_exceeded", `This app's state would exceed ${APP_LIMITS.stateBytes / 1024 / 1024} MB; nothing was saved.`);
      }
      this.setMeta("bytes", bytes);
      this.setMeta("seq", this.meta("seq") + 1);
      return changed;
    });
  }

  /** Reads state: the given keys, or a page of a prefix. Never waits for a running action and never sees its unsaved writes. */
  readState(query: { keys: string[] } | { prefix: string; limit: number }): { stateSeq: number; rows: StateRow[] } {
    const buffer = new StateBuffer(this.sql);
    const rows =
      "keys" in query
        ? query.keys.flatMap((key) => {
            const json = buffer.get(key);
            return json === null ? [] : [{ key, json }];
          })
        : buffer.list(query.prefix, query.limit);
    return { stateSeq: this.meta("seq"), rows };
  }

  /** The space was deleted. Safe to repeat, and on a space that never was an app. */
  async purge() {
    await this.inTurn(async () => {
      await this.ctx.storage.deleteAll();
      this.ready = false;
    });
  }
}
