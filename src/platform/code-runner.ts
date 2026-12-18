import { RpcTarget } from "cloudflare:workers";
import * as z from "zod/v4";

import type { BlobKind } from "../db/schema";
import type { Env } from "../env";
import { sha256 } from "../lib/crypto";
import { SpaceError } from "./errors";
import { FETCH_LIMITS, hostProblem, Outbound, type OutboundSecrets, secretPlaceholder } from "./outbound";
import { ROLES, type Role } from "./roles";
import { SCHEDULE_LIMITS, type Schedule, scheduleInput } from "./schedule";

/**
 * Runs code a space's owner wrote, in a Dynamic Worker: its own isolate with no
 * network (ctx.fetch goes through outbound.ts), no bindings and a CPU limit. The only place that loads one, so the
 * limits and the usage count hold for every space type that runs user code.
 *
 * It stores no code and no state. The caller (e.g. AppSpaceDO) keeps both,
 * checks who may call a handler, and passes a StateHost for the one call.
 */

export const CODE_LIMITS = {
  /** Per call. Enforced by Cloudflare only; local dev and tests do not stop a busy loop. */
  cpuMs: 50,
  /** Per call, waiting included: a handler that never settles must not hold its space's queue. */
  wallMs: 10_000,
  /** The same for a handler that declares hosts. */
  networkWallMs: 20_000,
  codeBytes: 256 * 1024,
  handlers: 50,
  schemaChars: 8 * 1024,
  inputChars: 64 * 1024,
  resultChars: 256 * 1024,
} as const;

/** Part of the Worker id: bump it whenever HARNESS or the options in load() change. */
const RUNNER_VERSION = "4";
const COMPATIBILITY_DATE = "2026-10-09";

/** The main module of every Dynamic Worker. Values cross as JSON text, so nothing but data gets in or out. */
const HARNESS = `
import { WorkerEntrypoint } from "cloudflare:workers";
import * as handlers from "./actions.js";

const { parse, stringify } = JSON;
const failure = (error) => ({ ok: false, error: String(error?.message ?? error).slice(0, 2000) });

export default class extends WorkerEntrypoint {
  describe() {
    try {
      return { ok: true, json: stringify(Object.entries(handlers).map(([name, h]) => ({
        name, runnable: typeof h?.run === "function", description: h?.description, minRole: h?.minRole, input: h?.input, hosts: h?.hosts, schedule: h?.schedule,
      }))) };
    } catch (error) {
      return failure(error);
    }
  }

  async run(name, input, about, host, fileHost, outbound) {
    const state = {
      async get(key) {
        const json = await host.get(key);
        return json === null ? undefined : parse(json);
      },
      async set(key, value) {
        const json = stringify(value);
        if (json === undefined) throw new Error("ctx.state.set: the value is not JSON; use ctx.state.delete to remove a key");
        await host.set(key, json);
      },
      async delete(key) {
        await host.delete(key);
      },
      async list(prefix = "", options = {}) {
        return (await host.list(prefix, options.limit ?? null)).map((row) => ({ key: row.key, value: parse(row.json) }));
      },
    };
    const files = {
      attach: (id) => fileHost.attach(id),
      release: (id) => fileHost.release(id),
      get: (id) => fileHost.get(id),
    };
    const { viewer, timezone, scheduledFor, secrets, secretPlaceholders } = parse(about);
    // A placeholder, never the secret: Outbound swaps it in a request header, for the connection's hosts only.
    const secret = (name) => {
      const placeholder = secretPlaceholders[String(name)];
      if (!placeholder || !secrets.includes(String(name))) {
        throw new Error(\`ctx.secret: "\${String(name).slice(0, 60)}" is not a connection this app may use\${secrets.length ? \` (it may use: \${secrets.join(", ")})\` : ""}. The owner allows connections in the space's settings.\`);
      }
      return placeholder;
    };
    let notice = null;
    const notify = (message) => {
      if (notice) throw new Error("ctx.notify: one run may send one notification");
      notice = { title: message?.title, body: message?.body };
    };
    const fetch = async (url, init = {}) => {
      const { status, headers, body } = await outbound.fetch(String(url), {
        method: init.method, headers: [...new Headers(init.headers)], body: init.body ?? null,
      });
      return new Response([204, 205, 304].includes(status) ? null : body, { status, headers });
    };
    try {
      const result = await handlers[name].run(parse(input), {
        viewer, timezone, scheduledFor: scheduledFor === null ? null : new Date(scheduledFor), state, files, fetch, secret, notify,
      });
      return { ok: true, json: stringify(result) ?? "null", notice: notice && stringify(notice) };
    } catch (error) {
      return failure(error);
    }
  }
}
`;

export type CodeHandler = {
  name: string;
  description: string;
  minRole: Role;
  /** JSON Schema of the handler's argument; null when it takes none. */
  input: Record<string, unknown> | null;
  /** The only hosts its ctx.fetch may reach. Empty: no network. */
  hosts: string[];
  /** When the platform runs it by itself. Missing on apps published before schedules existed. */
  schedule?: Schedule | null;
};

/** Who is calling, as the handler sees it in ctx.viewer. */
export type CodeViewer = { userId: string; name: string; role: Role };

/** What a handler's ctx.state talks to. Values are JSON text. The caller decides when writes are kept. */
export abstract class StateHost extends RpcTarget {
  abstract get(key: string): string | null;
  abstract set(key: string, json: string): void;
  abstract delete(key: string): void;
  abstract list(prefix: string, limit: number | null): { key: string; json: string }[];
}

/** A stored file as a handler sees it. */
export type CodeFile = { id: string; kind: BlobKind; mime: string; bytes: number; width: number | null; height: number | null };

/** What a handler's ctx.files talks to: files by id, never their content. The caller decides when changes are kept. */
export abstract class FilesHost extends RpcTarget {
  abstract get(id: string): Promise<CodeFile | null>;
  abstract attach(id: string): Promise<CodeFile>;
  abstract release(id: string): Promise<void>;
}

/** What one run is told about itself. viewer is null when the platform runs it on its schedule. */
export type CodeRun = { viewer: CodeViewer | null; timezone: string; scheduledFor: Date | null };

/** What a scheduled handler asked to push to the members. */
export type CodeNotice = { title: string; body: string };

const noticeInput = z.object({ title: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(300) });

type Reply = { ok: true; json: string; notice?: string | null } | { ok: false; error: string };
type Harness = {
  describe(): Promise<Reply>;
  run(name: string, input: string, about: string, host: StateHost, files: FilesHost, outbound: Pick<Outbound, "fetch">): Promise<Reply>;
};

async function load(env: Env, spaceId: string, code: string): Promise<Harness> {
  // A stable id keeps the isolate warm and is billed once a day however often it runs. The space is
  // part of it: an isolate keeps module globals between calls, so two spaces must never share one.
  const id = `${spaceId}:${RUNNER_VERSION}:${await sha256(code)}`;
  const worker = env.CODE_LOADER.get(id, () => ({
    compatibilityDate: COMPATIBILITY_DATE,
    mainModule: "harness.js",
    modules: { "harness.js": HARNESS, "actions.js": code },
    env: {},
    globalOutbound: null,
    limits: { cpuMs: CODE_LIMITS.cpuMs },
  }));
  return worker.getEntrypoint() as unknown as Harness;
}

/** One call into the Dynamic Worker: bounded in time, counted, and every failure the code's, not ours. */
async function call(env: Env, spaceId: string, invoke: () => Promise<Reply>, options: { outbound?: Outbound; wallMs?: number; scheduled?: boolean } = {}): Promise<Extract<Reply, { ok: true }>> {
  const { outbound, wallMs = CODE_LIMITS.wallMs, scheduled = false } = options;
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reply: Reply;
  try {
    const timeout = new Promise<Reply>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, error: `It did not finish within ${wallMs / 1000} s.` }), wallMs);
    });
    reply = await Promise.race([invoke(), timeout]);
  } catch (error) {
    // The code did not compile, threw while loading, or hit the CPU or memory limit.
    reply = { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
    outbound?.close();
  }
  if (reply.ok && reply.json.length > CODE_LIMITS.resultChars) {
    reply = { ok: false, error: `The result is larger than ${CODE_LIMITS.resultChars / 1024} KB.` };
  }
  await recordUsage(env, spaceId, { failed: !reply.ok, durationMs: Date.now() - started, fetches: outbound?.requests ?? 0, scheduled });
  if (!reply.ok) throw new SpaceError("invalid_input", reply.error, { reason: "code_error" });
  return reply;
}

/** One row per space and UTC day. Kept when the space is deleted: it holds counts only. */
async function recordUsage(env: Env, spaceId: string, run: { failed: boolean; durationMs: number; fetches: number; scheduled: boolean }) {
  try {
    await env.DB.prepare(
      `INSERT INTO code_usage (space_id, day, runs, failures, duration_ms, fetches, scheduled_runs) VALUES (?, ?, 1, ?, ?, ?, ?)
       ON CONFLICT (space_id, day) DO UPDATE SET runs = runs + 1, failures = failures + excluded.failures, duration_ms = duration_ms + excluded.duration_ms, fetches = fetches + excluded.fetches, scheduled_runs = scheduled_runs + excluded.scheduled_runs`,
    )
      .bind(spaceId, new Date().toISOString().slice(0, 10), run.failed ? 1 : 0, run.durationMs, run.fetches, run.scheduled ? 1 : 0)
      .run();
  } catch (error) {
    // Losing a count must not fail a call that already ran.
    console.error("code usage not recorded", error);
  }
}

const describedHandlers = z.array(
  z.object({
    name: z.string(),
    runnable: z.boolean(),
    description: z.string().trim().min(1).max(1000),
    minRole: z.enum(ROLES).default("member"),
    input: z.record(z.string(), z.unknown()).optional(),
    hosts: z.array(z.string()).max(FETCH_LIMITS.hosts).default([]),
    schedule: scheduleInput.optional(),
  }),
);

/**
 * Schema keywords refused at publish. Input is validated here in the platform, and these would
 * let the author's schema run an arbitrary regular expression or recurse outside the sandbox.
 */
const REFUSED_KEYWORDS = new Set(["pattern", "patternProperties", "$ref", "$dynamicRef", "$recursiveRef"]);

/** Walks schemas, not the property names inside `properties`: a field may well be called "pattern". */
function refusedKeyword(schema: unknown): string | null {
  if (Array.isArray(schema)) return schema.map(refusedKeyword).find(Boolean) ?? null;
  if (!schema || typeof schema !== "object") return null;
  for (const [key, value] of Object.entries(schema)) {
    if (REFUSED_KEYWORDS.has(key)) return key;
    if (key === "enum" || key === "const" || key === "default" || key === "examples") continue;
    const named = ["properties", "$defs", "definitions", "dependentSchemas"].includes(key) && value && typeof value === "object";
    const found = refusedKeyword(named ? Object.values(value) : value);
    if (found) return found;
  }
  return null;
}

const toValidator = (schema: Record<string, unknown>) => z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);

/** Loads the code once and returns the handlers it exports. Throws a SpaceError that says what to fix. */
export async function describeCode(env: Env, spaceId: string, code: string): Promise<CodeHandler[]> {
  if (new TextEncoder().encode(code).length > CODE_LIMITS.codeBytes) {
    throw new SpaceError("payload_too_large", `The code is larger than ${CODE_LIMITS.codeBytes / 1024} KB.`);
  }
  const harness = await load(env, spaceId, code);
  const raw = JSON.parse((await call(env, spaceId, () => harness.describe())).json) as { name: string; runnable: boolean; input?: unknown }[];
  const fail = (message: string): never => {
    throw new SpaceError("invalid_input", message, { reason: "code_error" });
  };
  if (!raw.length) fail("The code exports no actions. Export each one: export const add = { description, input, async run(args, ctx) { … } }.");
  if (raw.length > CODE_LIMITS.handlers) fail(`The code exports more than ${CODE_LIMITS.handlers} actions.`);
  for (const h of raw) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(h.name) || h.name === "default") fail(`"${h.name}" is not a usable action name: use a named export of letters, digits and _.`);
    if (!h.runnable) fail(`Export "${h.name}" has no run function. Only actions may be exported.`);
  }
  const parsed = describedHandlers.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return fail(`Action "${raw[Number(issue.path[0])]?.name}": ${issue.path.slice(1).join(".")}: ${issue.message}`);
  }
  if (parsed.data.filter((h) => h.schedule).length > SCHEDULE_LIMITS.perApp) fail(`At most ${SCHEDULE_LIMITS.perApp} actions may have a schedule.`);
  return parsed.data.map(({ name, description, minRole, input, hosts, schedule }) => {
    for (const host of hosts) {
      const problem = hostProblem(host, env.APP_URL);
      if (problem) fail(`Action "${name}": hosts: "${host}": ${problem}.`);
    }
    if (input) {
      if (JSON.stringify(input).length > CODE_LIMITS.schemaChars) fail(`Action "${name}": the input schema is too large.`);
      if (input.type !== "object") fail(`Action "${name}": the input schema must have type "object".`);
      const refused = refusedKeyword(input);
      if (refused) fail(`Action "${name}": the input schema uses ${refused}, which is not supported; check it inside run instead.`);
      let validator: ReturnType<typeof toValidator> | undefined;
      try {
        validator = toValidator(input);
      } catch (error) {
        fail(`Action "${name}": invalid input schema: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (schedule && !validator!.safeParse({}).success) fail(`Action "${name}" has a schedule, so it must also run without arguments.`);
    }
    return { name, description, minRole, input: input ?? null, hosts, schedule: schedule ?? null };
  });
}

/** Validates the input and runs one handler. Returns what it returned and, on a schedule, the notification it asked for; throws a SpaceError if it failed. */
export async function runCode(
  env: Env,
  target: { spaceId: string; code: string; handler: CodeHandler },
  input: Record<string, unknown>,
  run: CodeRun,
  state: StateHost,
  files: FilesHost,
  /** Runs before each request the code makes; throws to refuse it. */
  countFetch: () => void,
  /** The connections this app may use; null when it may use none. */
  secrets: OutboundSecrets | null = null,
): Promise<{ result: unknown; notice: CodeNotice | null }> {
  const { handler, spaceId, code } = target;
  let args: unknown = input;
  if (handler.input) {
    const parsed = toValidator(handler.input).safeParse(input);
    if (!parsed.success) throw new SpaceError("invalid_input", `${handler.name}: ${z.prettifyError(parsed.error)}`);
    args = parsed.data;
  }
  const json = JSON.stringify(args);
  if (json.length > CODE_LIMITS.inputChars) throw new SpaceError("payload_too_large", `The arguments are larger than ${CODE_LIMITS.inputChars / 1024} KB.`);
  const harness = await load(env, spaceId, code);
  const outbound = new Outbound(handler.hosts, countFetch, secrets);
  const names = secrets ? [...secrets.byName.keys()] : [];
  const about = JSON.stringify({ ...run, secrets: names, secretPlaceholders: Object.fromEntries(names.map((n) => [n, secretPlaceholder(n, secrets!.nonce)])) });
  const wallMs = handler.hosts.length ? CODE_LIMITS.networkWallMs : CODE_LIMITS.wallMs;
  const scheduled = run.scheduledFor !== null;
  const reply = await call(env, spaceId, () => harness.run(handler.name, json, about, state, files, outbound), { outbound, wallMs, scheduled });
  let notice: CodeNotice | null = null;
  if (reply.notice) {
    // Checked on every run, so a mistake shows when the author tries the action by hand.
    const parsed = noticeInput.safeParse(JSON.parse(reply.notice));
    if (!parsed.success) throw new SpaceError("invalid_input", `ctx.notify: ${z.prettifyError(parsed.error)}`, { reason: "code_error" });
    if (scheduled) notice = parsed.data;
  }
  return { result: JSON.parse(reply.json), notice };
}
