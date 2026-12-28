import { DurableObject } from "cloudflare:workers";

import type { Env } from "../../env";
import { CODE_LIMITS, type CodeHandler, type CodeNotice, type CodeRun, type CodeViewer, describeCode, runCode } from "../../platform/code-runner";
import { type ErrorCode, SpaceError } from "../../platform/errors";
import { recordMeters } from "../../platform/meter";
import { checkPublish, checkRun, checkScheduled, checkSchedules } from "../../platform/plans";
import { sha256 } from "../../lib/crypto";
import { hasRole } from "../../platform/roles";
import type { Schedule } from "../../platform/schedule";
import { FilesBuffer } from "./files";
import { APP_LIMITS, StateBuffer, type StateRow } from "./state";

/** How long a check that the owner's plan and credit allow runs is reused. */
const CREDIT_CHECK_MS = 5 * 60 * 1000;

/** Errors cross the RPC boundary as values: a thrown SpaceError would arrive without its code. */
export type AppReply<T> = { ok: true; value: T } | { ok: false; error: { code: ErrorCode; message: string; details?: Record<string, unknown> } };

/** actions.js holds the actions, index.html the page members see. An app may have either or both. */
export const APP_FILES = ["actions.js", "index.html"] as const;
export type AppFile = (typeof APP_FILES)[number];

/** The page as its owner is trying it out: kept next to the live files, numbered on its own, gone once any page is published. */
const DRAFT = "index.html#draft";

/** version counts publishes of any file. draft: the number of the page's draft, 0 if there is none. */
export type AppInfo = { version: number; pageVersion: number; draft: number; actions: CodeHandler[]; stateSeq: number; runsToday: number };

/** Open pages one member may have connected at once; a further one still has its 30-second check. */
const MAX_SOCKETS_PER_USER = 20;

/** How a scheduled run went. Kept until the action's next one, so asking again gets the same answer instead of a second run. */
export type ScheduledOutcome = { dueAt: number; error: { code: ErrorCode; message: string } | null; notice: CodeNotice | null };

const today = () => new Date().toISOString().slice(0, 10);

/**
 * One per app space (named by the space id). Holds the app's code and its
 * state, and runs its actions one at a time: each action sees what the last
 * one saved, and its writes are kept together or not at all. It trusts its
 * caller for membership; it checks an action's minRole itself, against the
 * same code it is about to run. Open pages hold a WebSocket here (Hibernation
 * API, so waiting costs nothing) and are told when the state changes.
 */
export class AppSpaceDO extends DurableObject<Env> {
  private tail: Promise<unknown> = Promise.resolve();
  private ready = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /**
   * WebSocket upgrade from an open page, forwarded by the Worker after it
   * checked the membership. Each message is { stateSeq }: the current one at
   * once, then one per change. Never the state itself, which pages read
   * through get_state as before.
   */
  override async fetch(request: Request): Promise<Response> {
    const userId = request.headers.get("x-user-id");
    if (!userId || request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket upgrade", { status: 426 });
    if (this.ctx.getWebSockets(userId).length >= MAX_SOCKETS_PER_USER) return new Response("Too many open pages", { status: 429 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [userId]);
    server.send(JSON.stringify({ stateSeq: this.meta("seq") }));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Pages only listen. */
  override webSocketMessage(ws: WebSocket) {
    ws.close(1008, "Unexpected message");
  }

  private announce() {
    const message = JSON.stringify({ stateSeq: this.meta("seq") });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        // Closing: the page connects again and is told then.
      }
    }
  }

  /** Closes a member's connections, or everyone's. 4003 tells the page not to come back. */
  disconnect(userId?: string) {
    for (const ws of this.ctx.getWebSockets(userId)) ws.close(4003, "No longer a member");
  }

  private get sql() {
    if (!this.ready) {
      const sql = this.ctx.storage.sql;
      sql.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID");
      // The live files. version: the app version that published this one.
      sql.exec("CREATE TABLE IF NOT EXISTS file (path TEXT PRIMARY KEY, content TEXT NOT NULL, version INTEGER NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)");
      // version: publishes so far. actions: what actions.js exports, as JSON. draft: page drafts so far. seq: state changes so far. bytes: size of state. day, runs, fetches, writes: today's calls, requests and changed keys. versions: hashes of the code loaded today. scheduled:<action>: its last ScheduledOutcome, as JSON.
      sql.exec("CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value) WITHOUT ROWID");
      this.ready = true;
    }
    return this.ctx.storage.sql;
  }

  private meta(name: "version" | "draft" | "seq" | "bytes" | "runs" | "fetches" | "writes"): number {
    return Number(this.sql.exec<{ value: number }>("SELECT value FROM meta WHERE name = ?", name).toArray()[0]?.value ?? 0);
  }

  private setMeta(name: string, value: number | string) {
    this.sql.exec("INSERT INTO meta (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value", name, value);
  }

  private runsToday(): number {
    const day = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE name = 'day'").toArray()[0]?.value;
    return day === today() ? this.meta("runs") : 0;
  }

  /** When the app was last allowed to run; the check is repeated after CREDIT_CHECK_MS. */
  private creditCheckedAt = 0;

  /**
   * Runs count against the space owner's plan and credit: none left, no run. A positive answer is
   * reused for a few minutes (runs in between may overshoot a little); a negative
   * one is not, so new credit lets the app run again at once.
   */
  private async requireCredit(spaceId: string) {
    const now = Date.now();
    if (now - this.creditCheckedAt < CREDIT_CHECK_MS) return;
    await checkRun(this.env, spaceId, now);
    this.creditCheckedAt = now;
  }

  /** Counts a run before it starts, so failing code counts too. */
  private countRun() {
    const runs = this.runsToday();
    if (!runs) {
      this.setMeta("fetches", 0);
      this.setMeta("writes", 0);
      this.setMeta("versions", "");
    }
    this.setMeta("day", today());
    this.setMeta("runs", runs + 1);
  }

  /**
   * Counts a version of the code the first time it is loaded in a day, as Cloudflare bills it. A new
   * RUNNER_VERSION is ours to pay, so only the code itself tells versions apart. Call after countRun.
   */
  private async countVersion(spaceId: string, code: string) {
    // Refused before it is loaded.
    if (new TextEncoder().encode(code).length > CODE_LIMITS.codeBytes) return;
    const version = (await sha256(code)).slice(0, 16);
    const seen = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE name = 'versions'").toArray()[0]?.value ?? "";
    if (seen.split(" ").includes(version)) return;
    this.setMeta("versions", `${seen} ${version}`.trim());
    this.ctx.waitUntil(recordMeters(this.env, spaceId, { add: { code_versions: 1 } }));
  }

  private countFetch() {
    const fetches = this.meta("fetches");
    if (fetches >= APP_LIMITS.fetchesPerDay) throw new Error(`ctx.fetch: this app has used its ${APP_LIMITS.fetchesPerDay} requests for today; the count restarts at 00:00 UTC`);
    this.setMeta("fetches", fetches + 1);
  }

  private file(path: AppFile | typeof DRAFT) {
    return this.sql.exec<{ content: string; version: number }>("SELECT content, version FROM file WHERE path = ?", path).toArray()[0] ?? null;
  }

  private actions(): CodeHandler[] {
    const json = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE name = 'actions'").toArray()[0]?.value;
    return json ? (JSON.parse(json) as CodeHandler[]) : [];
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
    return {
      version: this.meta("version"),
      pageVersion: this.file("index.html")?.version ?? 0,
      draft: this.file(DRAFT)?.version ?? 0,
      actions: this.actions(),
      stateSeq: this.meta("seq"),
      runsToday: this.runsToday(),
    };
  }

  /** version is the app's, the one publish() expects. */
  readFile(path: AppFile): { version: number; content: string | null } {
    return { version: this.meta("version"), content: this.file(path)?.content ?? null };
  }

  readDraft(): { draft: number; content: string | null } {
    const file = this.file(DRAFT);
    return { draft: file?.version ?? 0, content: file?.content ?? null };
  }

  private save(path: AppFile | typeof DRAFT, content: string, version: number, userId: string) {
    this.sql.exec("INSERT OR REPLACE INTO file (path, content, version, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)", path, content, version, userId, Date.now());
  }

  private checkVersion(expected: number | null) {
    const current = this.meta("version");
    if (expected !== null && expected !== current) {
      throw new SpaceError("conflict", `The live version is ${current}, not ${expected}. Read the file again and redo the change.`, { version: current });
    }
    return current;
  }

  /** Makes a page live, and the draft void: it was made from the page before. Call inside a transaction. */
  private savePage(content: string, userId: string): number {
    const version = this.meta("version") + 1;
    this.save("index.html", content, version, userId);
    this.sql.exec("DELETE FROM file WHERE path = ?", DRAFT);
    this.setMeta("version", version);
    return version;
  }

  /** Keeps a page for its owner to look at, in place of the last draft. Members see no change. */
  saveDraft(content: string, userId: string, expectedVersion: number | null) {
    return this.inTurn(() => {
      const version = this.checkVersion(expectedVersion);
      const draft = this.meta("draft") + 1;
      this.ctx.storage.transactionSync(() => {
        this.save(DRAFT, content, draft, userId);
        this.setMeta("draft", draft);
      });
      return { version, draft };
    });
  }

  /** Makes draft number `draft` live: the one the owner saw, or nothing. */
  publishDraft(draft: number, userId: string) {
    return this.inTurn(() => {
      const file = this.file(DRAFT);
      if (!file) throw new SpaceError("not_found", "There is no draft: it was published, or another page was.");
      if (file.version !== draft) throw new SpaceError("conflict", `The draft is now number ${file.version}, not ${draft}. Look at it before publishing.`, { draft: file.version });
      return { version: this.ctx.storage.transactionSync(() => this.savePage(file.content, userId)), actions: this.actions() };
    });
  }

  /** Makes a file live; actions.js is checked in the sandbox first. `expectedVersion` refuses to overwrite what the caller has not seen. */
  publish(spaceId: string, path: AppFile, content: string, userId: string, expectedVersion: number | null) {
    return this.inTurn(async () => {
      const current = this.checkVersion(expectedVersion);
      if (path === "index.html") {
        return { version: this.ctx.storage.transactionSync(() => this.savePage(content, userId)), actions: this.actions() };
      }
      await this.requireCredit(spaceId);
      await checkPublish(this.env, spaceId);
      this.countRun();
      await this.countVersion(spaceId, content);
      // Not left for after the reply: the next publish is checked against it.
      await recordMeters(this.env, spaceId, { add: { publishes: 1 } });
      const actions = await describeCode(this.env, spaceId, content);
      await checkSchedules(this.env, spaceId, actions.flatMap((a) => a.schedule ?? []));
      this.ctx.storage.transactionSync(() => {
        this.save(path, content, current + 1, userId);
        this.setMeta("actions", JSON.stringify(actions));
        this.setMeta("version", current + 1);
      });
      return { version: current + 1, actions };
    });
  }

  callAction(spaceId: string, name: string, input: Record<string, unknown>, viewer: CodeViewer, timezone: string) {
    return this.inTurn(async () => {
      const code = this.file("actions.js");
      if (!code) throw new SpaceError("not_found", "This app has no actions yet. Its owner publishes them with write_app_file.");
      const actions = this.actions();
      const handler = actions.find((a) => a.name === name);
      if (!handler) {
        throw new SpaceError("not_found", `This app has no action "${name}".`, { actions: actions.filter((a) => hasRole(viewer.role, a.minRole)).map((a) => a.name) });
      }
      if (!hasRole(viewer.role, handler.minRole)) throw new SpaceError("forbidden", `Action ${name} requires the ${handler.minRole} role; you are ${viewer.role}.`);
      const { result, changed } = await this.execute(spaceId, code.content, handler, input, { viewer, timezone, scheduledFor: null });
      return { result, changed, stateSeq: this.meta("seq") };
    });
  }

  /** Runs a handler and saves what it did to state and files, or nothing. `alongside` is saved in the same transaction as the state. */
  private async execute(spaceId: string, code: string, handler: CodeHandler, input: Record<string, unknown>, run: CodeRun, alongside?: (notice: CodeNotice | null) => void) {
    await this.requireCredit(spaceId);
    if (run.scheduledFor) await checkScheduled(this.env, spaceId, handler.name);
    this.countRun();
    await this.countVersion(spaceId, code);
    const buffer = new StateBuffer(this.sql);
    const files = new FilesBuffer(this.env, spaceId, run.viewer?.userId ?? null);
    let outcome: Awaited<ReturnType<typeof runCode>>;
    try {
      outcome = await runCode(this.env, { spaceId, code, handler }, input, run, buffer, files, () => this.countFetch());
    } finally {
      // Code that is still running after a timeout can no longer read or write.
      buffer.close();
      files.close();
    }
    const takeBack = await files.keep();
    let changed: number;
    try {
      changed = this.ctx.storage.transactionSync(() => {
        alongside?.(outcome.notice);
        return this.commit(buffer, run.viewer?.userId ?? "schedule");
      });
    } catch (error) {
      await takeBack();
      throw error;
    }
    if (changed) {
      this.announce();
      this.ctx.waitUntil(recordMeters(this.env, spaceId, { add: { state_writes: changed }, set: { state_bytes: this.meta("bytes") } }));
    }
    await files.drop();
    return { result: outcome.result, changed: changed + files.changed };
  }

  /**
   * Runs an action for its planned time `dueAt`, once: the queue may deliver
   * the same one again. Null when the live code no longer has this schedule.
   * A failure of the action is an outcome; only a failure of ours throws, and
   * is tried again by the queue.
   */
  async runScheduled(spaceId: string, name: string, schedule: Schedule, dueAt: number, timezone: string): Promise<ScheduledOutcome | null> {
    const reply = await this.inTurn(async () => {
      const key = `scheduled:${name}`;
      const last = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE name = ?", key).toArray()[0]?.value;
      const before = last ? (JSON.parse(last) as ScheduledOutcome) : null;
      if (before && before.dueAt >= dueAt) return before.dueAt === dueAt ? before : null;
      const code = this.file("actions.js");
      const handler = this.actions().find((a) => a.name === name);
      if (!code || !handler || JSON.stringify(handler.schedule ?? null) !== JSON.stringify(schedule)) return null;

      const save = (outcome: ScheduledOutcome) => {
        this.setMeta(key, JSON.stringify(outcome));
        return outcome;
      };
      let outcome: ScheduledOutcome | undefined;
      try {
        await this.execute(spaceId, code.content, handler, {}, { viewer: null, timezone, scheduledFor: new Date(dueAt) }, (notice) => {
          outcome = save({ dueAt, error: null, notice });
        });
        return outcome!;
      } catch (error) {
        if (!(error instanceof SpaceError)) throw error;
        return save({ dueAt, error: { code: error.code, message: error.message.slice(0, 500) }, notice: null });
      }
    });
    return reply.ok ? reply.value : null;
  }

  /** Saves an action's writes; returns how many keys really changed. Call inside a transaction. */
  private commit(buffer: StateBuffer, userId: string): number {
    const { changed, bytesDelta } = buffer.apply(userId, Date.now());
    if (!changed) return 0;
    const writes = this.meta("writes") + changed;
    // Throwing rolls the transaction back.
    if (writes > APP_LIMITS.writesPerDay) {
      throw new SpaceError("rate_limited", `This app may change ${APP_LIMITS.writesPerDay} values a day; nothing was saved. The count restarts at 00:00 UTC.`);
    }
    this.setMeta("writes", writes);
    const bytes = this.meta("bytes") + bytesDelta;
    // Shrinking is always allowed.
    if (bytes > APP_LIMITS.stateBytes && bytesDelta > 0) {
      throw new SpaceError("quota_exceeded", `This app's state would exceed ${APP_LIMITS.stateBytes / 1024 / 1024} MB; nothing was saved.`);
    }
    this.setMeta("bytes", bytes);
    this.setMeta("seq", this.meta("seq") + 1);
    return changed;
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
    this.disconnect();
    await this.inTurn(async () => {
      await this.ctx.storage.deleteAll();
      this.ready = false;
    });
  }
}
