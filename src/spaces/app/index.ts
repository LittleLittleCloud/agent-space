import * as z from "zod/v4";

import type { Env } from "../../env";
import { CODE_LIMITS } from "../../platform/code-runner";
import { FETCH_LIMITS } from "../../platform/outbound";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import { type ActionTool, defineSpaceType, type ReadTool, type ToolContext } from "../../platform/space-type";
import { APP_FILES, type AppReply, type AppSpaceDO } from "./do";
import { APP_LIMITS } from "./state";
import { appText, appUiMessages } from "./text";

/** The DO's methods as the caller sees them. Cloudflare's own RPC types turn results that hold `unknown` into never. */
type AppStub = {
  [K in "info" | "readFile" | "publish" | "callAction" | "readState" | "purge"]: (...args: Parameters<AppSpaceDO[K]>) => Promise<Awaited<ReturnType<AppSpaceDO[K]>>>;
};

export const appStub = (env: Env, spaceId: string) => env.APP_SPACE.get(env.APP_SPACE.idFromName(spaceId)) as unknown as AppStub;

function unwrap<T>(reply: AppReply<T>): T {
  if (reply.ok) return reply.value;
  throw new SpaceError(reply.error.code, reply.error.message, reply.error.details);
}

const text = (ctx: ToolContext) => appText[ctx.space.locale];

const path = z.enum(APP_FILES).describe("actions.js holds the app's actions; index.html is the page members see.");

const listActions: ReadTool<{}> = {
  kind: "read",
  name: "list_actions",
  title: "List the app's actions",
  description: "The actions the user may call in this app, each with its description the JSON Schema of its arguments and the hosts it contacts. pageVersion is 0 while the app has no page.",
  input: {},
  minRole: "viewer",
  async run(ctx) {
    const app = await appStub(ctx.env, ctx.space.id).info();
    return {
      version: app.version,
      pageVersion: app.pageVersion,
      stateSeq: app.stateSeq,
      runsToday: app.runsToday,
      runsPerDay: APP_LIMITS.runsPerDay,
      actions: app.actions.filter((a) => hasRole(ctx.actor.role, a.minRole)),
    };
  },
};

const callInput = {
  action: z.string().min(1).max(64).describe("Name of the action, from list_actions."),
  args: z.record(z.string(), z.unknown()).optional().describe("The action's arguments, matching its input schema."),
};

const callAction: ActionTool<typeof callInput> = {
  kind: "action",
  name: "call_action",
  title: "Call an action",
  description: "Runs one of the app's actions and returns its result. Each action has its own required role (see list_actions). If it fails, nothing it wrote is saved.",
  input: callInput,
  // Each action's own minRole is checked by AppSpaceDO.
  minRole: "viewer",
  destructive: true,
  async run(ctx, input) {
    const args = input.args ?? {};
    const viewer = { userId: ctx.actor.userId, name: ctx.actor.displayName, role: ctx.actor.role };
    const { result, changed, stateSeq } = unwrap(await appStub(ctx.env, ctx.space.id).callAction(ctx.space.id, input.action, args, viewer));
    return {
      result: { action: input.action, result, stateSeq },
      // Only calls that changed the app are worth a line in the activity log.
      activity: changed
        ? {
            entityType: "action",
            entityId: input.action,
            action: "call",
            summary: text(ctx).called(ctx.actor.displayName, input.action),
            data: { after: { args: JSON.stringify(args).slice(0, 500), stateSeq } },
          }
        : null,
    };
  },
};

const stateInput = {
  keys: z.array(z.string().min(1).max(APP_LIMITS.keyChars)).min(1).max(100).optional().describe("Read exactly these keys."),
  prefix: z.string().max(APP_LIMITS.keyChars).optional().describe('Or every key that starts with this, e.g. "todo:". Omit both for all keys.'),
  limit: z.number().int().min(1).max(APP_LIMITS.listMax).optional().describe(`With prefix: at most this many keys (default ${APP_LIMITS.listDefault}).`),
};

const getState: ReadTool<typeof stateInput> = {
  kind: "read",
  name: "get_state",
  title: "Read the app's state",
  description: "What the app has stored, as key → value. stateSeq goes up with every change, so compare it to see whether anything is new.",
  input: stateInput,
  minRole: "viewer",
  async run(ctx, input) {
    const query = input.keys ? { keys: input.keys } : { prefix: input.prefix ?? "", limit: input.limit ?? APP_LIMITS.listDefault };
    const { stateSeq, rows } = await appStub(ctx.env, ctx.space.id).readState(query);
    return { stateSeq, values: Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.json) as unknown])) };
  },
};

const readFile: ReadTool<{ path: typeof path }> = {
  kind: "read",
  name: "read_app_file",
  title: "Read the app's files",
  description: "The live source of one of the app's files (null if it has none), with the app's version.",
  input: { path },
  minRole: "owner",
  async run(ctx, input) {
    return { path: input.path, ...(await appStub(ctx.env, ctx.space.id).readFile(input.path)) };
  },
};

const writeInput = {
  path,
  content: z.string().min(1).max(APP_LIMITS.pageBytes).describe("The whole file."),
  expectedVersion: z.number().int().min(0).optional().describe("The version read_app_file returned. Refused if someone published since."),
};

const writeFile: ActionTool<typeof writeInput> = {
  kind: "action",
  name: "write_app_file",
  title: "Publish one of the app's files",
  description: "Replaces actions.js or index.html. It is live for every member as soon as this returns. actions.js is checked first: code that does not load is refused and the old version stays.",
  input: writeInput,
  minRole: "owner",
  destructive: true,
  async run(ctx, input) {
    if (input.path === "index.html" && new TextEncoder().encode(input.content).length > APP_LIMITS.pageBytes) {
      throw new SpaceError("payload_too_large", `The page is larger than ${APP_LIMITS.pageBytes / 1024} KB.`);
    }
    const published = unwrap(await appStub(ctx.env, ctx.space.id).publish(ctx.space.id, input.path, input.content, ctx.actor.userId, input.expectedVersion ?? null));
    return {
      result: { path: input.path, ...published },
      activity: {
        entityType: "file",
        entityId: input.path,
        action: "publish",
        summary: text(ctx).published(ctx.actor.displayName, input.path, published.version),
        data: { after: { version: published.version, actions: published.actions.map((a) => a.name) } },
      },
    };
  },
};

export const appSpace = defineSpaceType({
  id: "app",
  displayName: { en: "App", "zh-CN": "应用" },
  description: {
    en: "A small app your agent writes for you: its own page, actions and data, shared by every member and their agents.",
    "zh-CN": "让 agent 帮你写一个小应用：有自己的页面、操作和数据，所有成员和他们的 agent 都能用。",
  },
  uiMessages: appUiMessages,
  webViews: ["actions"],
  agentGuide: [
    "This space is one small app. Its owner writes the code; members use it through actions. Start with list_actions, then call_action. get_state reads what the app stored.",
    "An app always has two files; until index.html is published, members see an empty page. They are actions.js (what it can do) and index.html (the space's home page). In actions.js every named export is an action: { description, minRole, input, run }. description is required. minRole is viewer, member (the default), admin or owner. input is a JSON Schema with type \"object\" (no pattern and no $ref); leave it out for an action without arguments.",
    'Example: export const vote = { description: "Vote for an option", input: { type: "object", properties: { option: { type: "string" } }, required: ["option"] }, async run({ option }, ctx) { const votes = (await ctx.state.get("votes")) ?? {}; votes[option] = (votes[option] ?? 0) + 1; await ctx.state.set("votes", votes); return votes; } };',
    `run(args, ctx) gets ctx.viewer ({ userId, name, role }) and ctx.state: await get(key), set(key, value), delete(key), list(prefix, { limit }) → [{ key, value }]. Values are JSON, up to ${APP_LIMITS.valueBytes / 1024} KB each and ${APP_LIMITS.stateBytes / 1024 / 1024} MB in all. Keep lists as one key per item ("todo:<id>"), not one big array. An app may change ${APP_LIMITS.writesPerDay} values a day.`,
    "Actions run one at a time. If run throws, nothing it wrote is saved, and the message of the error is what the caller sees. Keep data only in ctx.state: variables outside run may vanish or survive between calls.",
    `An action that needs outside data lists the hosts: hosts: ["api.example.com"] next to description, then const res = await ctx.fetch("https://api.example.com/...", { method, headers, body }) inside run; res is a normal Response. Only https, GET and POST, exact host names (redirects must stay on listed hosts), text bodies. Up to ${FETCH_LIMITS.perCall} requests and ${CODE_LIMITS.networkWallMs / 1000} s per call, ${FETCH_LIMITS.responseBytes / 1024 / 1024} MB per response, ${APP_LIMITS.fetchesPerDay} requests a day. Other calls wait while one runs, so split long work over several calls and cache results in ctx.state. Members see which hosts an action contacts. A request that was sent is not undone when run throws.`,
    `Actions have no other network access, no npm packages and ${CODE_LIMITS.cpuMs} ms of CPU (waiting for the network does not count). There is no timer and no language model: you run an action on the user's behalf, and you do the thinking and pass the result to an action.`,
    `index.html is one self-contained page, up to ${APP_LIMITS.pageBytes / 1024} KB: inline <style> and <script>, images as data: URLs. It runs in a sandbox: nothing loads from the network (no CDN, fonts or fetch), and there is no localStorage, alert, confirm, popup or link to other sites.`,
    "The page talks to the app through window.app, ready before its scripts run: app.viewer ({ userId, name, role }) and app.locale; await app.call(action, args) returns the action's result or throws an Error with its message; await app.state({ keys: [...] }) or app.state({ prefix, limit }) returns { key: value }; app.onChange(fn) runs fn when anyone changed the state (checked every 30 s, and once this page's own calls are done). Typical page: define render() using app.state, call it once, and pass it to app.onChange.",
    "Write the page for phones first, support dark mode with prefers-color-scheme, escape state before putting it in HTML (other members wrote it; prefer textContent), and hide controls the viewer's role cannot use.",
    "Publish actions.js before an index.html that needs its new actions.",
    "Every member can read all of the state with get_state, viewers included: do not store secrets in it (an API key belongs in actions.js, which only the owner can read). Put finer rules (\"only the author may delete\") in run, using ctx.viewer.userId.",
    "To change the app (owner only): read_app_file, edit, then write_app_file with expectedVersion. It goes live at once for everyone, so say what will change first, and keep reading the state shapes that older versions wrote.",
  ].join("\n"),
  settingsSchema: z.object({}),
  tools: [listActions, callAction, getState, readFile, writeFile],
  // Nothing in D1: code and state live in the space's AppSpaceDO.
  deleteSpaceData: () => [],
  purgeSpaceData: (env, spaceId) => appStub(env, spaceId).purge(),
});
