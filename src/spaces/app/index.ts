import * as z from "zod/v4";

import type { Env } from "../../env";
import { CODE_LIMITS } from "../../platform/code-runner";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import { type ActionTool, defineSpaceType, type ReadTool, type ToolContext } from "../../platform/space-type";
import type { AppReply, AppSpaceDO } from "./do";
import { APP_LIMITS } from "./state";
import { appText, appUiMessages } from "./text";

/** The DO's methods as the caller sees them. Cloudflare's own RPC types turn results that hold `unknown` into never. */
type AppStub = {
  [K in "info" | "readCode" | "publish" | "callAction" | "readState" | "purge"]: (...args: Parameters<AppSpaceDO[K]>) => Promise<Awaited<ReturnType<AppSpaceDO[K]>>>;
};

const appStub = (env: Env, spaceId: string) => env.APP_SPACE.get(env.APP_SPACE.idFromName(spaceId)) as unknown as AppStub;

function unwrap<T>(reply: AppReply<T>): T {
  if (reply.ok) return reply.value;
  throw new SpaceError(reply.error.code, reply.error.message, reply.error.details);
}

const text = (ctx: ToolContext) => appText[ctx.space.locale];

/** One file today; the page (index.html) comes next. */
const path = z.enum(["actions.js"]).describe("The app's file. actions.js holds its actions.");

const listActions: ReadTool<{}> = {
  kind: "read",
  name: "list_actions",
  title: "List the app's actions",
  description: "The actions the user may call in this app, each with its description and the JSON Schema of its arguments.",
  input: {},
  minRole: "viewer",
  async run(ctx) {
    const app = await appStub(ctx.env, ctx.space.id).info();
    return {
      version: app.version,
      updatedAt: app.updatedAt,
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
  title: "Read the app's code",
  description: "The live source of one of the app's files, with its version.",
  input: { path },
  minRole: "owner",
  async run(ctx, input) {
    const code = await appStub(ctx.env, ctx.space.id).readCode();
    return { path: input.path, version: code?.version ?? 0, content: code?.source ?? null };
  },
};

const writeInput = {
  path,
  content: z.string().min(1).max(CODE_LIMITS.codeBytes).describe("The whole file."),
  expectedVersion: z.number().int().min(0).optional().describe("The version read_app_file returned. Refused if someone published since."),
};

const writeFile: ActionTool<typeof writeInput> = {
  kind: "action",
  name: "write_app_file",
  title: "Publish the app's code",
  description: "Replaces a file of the app. It is checked first and live for every member as soon as this returns; code that does not load is refused and the old version stays.",
  input: writeInput,
  minRole: "owner",
  destructive: true,
  async run(ctx, input) {
    const published = unwrap(await appStub(ctx.env, ctx.space.id).publish(ctx.space.id, input.content, ctx.actor.userId, input.expectedVersion ?? null));
    return {
      result: { path: input.path, ...published },
      activity: {
        entityType: "file",
        entityId: input.path,
        action: "publish",
        summary: text(ctx).published(ctx.actor.displayName, published.version, published.actions.length),
        data: { after: { version: published.version, actions: published.actions.map((a) => a.name) } },
      },
    };
  },
};

export const appSpace = defineSpaceType({
  id: "app",
  displayName: { en: "App", "zh-CN": "应用" },
  description: {
    en: "A small app your agent writes for you: its own actions and data, used by every member's agent.",
    "zh-CN": "让 agent 帮你写一个小应用：有自己的操作和数据，所有成员的 agent 都能用。",
  },
  uiMessages: appUiMessages,
  agentGuide: [
    "This space is one small app. Its owner writes the code; members use it through actions. Start with list_actions, then call_action. get_state reads what the app stored.",
    "The app is one JavaScript module, actions.js. Every named export is an action: { description, minRole, input, run }. description is required. minRole is viewer, member (the default), admin or owner. input is a JSON Schema with type \"object\" (no pattern and no $ref); leave it out for an action without arguments.",
    'Example: export const vote = { description: "Vote for an option", input: { type: "object", properties: { option: { type: "string" } }, required: ["option"] }, async run({ option }, ctx) { const votes = (await ctx.state.get("votes")) ?? {}; votes[option] = (votes[option] ?? 0) + 1; await ctx.state.set("votes", votes); return votes; } };',
    `run(args, ctx) gets ctx.viewer ({ userId, name, role }) and ctx.state: await get(key), set(key, value), delete(key), list(prefix, { limit }) → [{ key, value }]. Values are JSON, up to ${APP_LIMITS.valueBytes / 1024} KB each and ${APP_LIMITS.stateBytes / 1024 / 1024} MB in all. Keep lists as one key per item ("todo:<id>"), not one big array.`,
    "Actions run one at a time. If run throws, nothing it wrote is saved, and the message of the error is what the caller sees. Keep data only in ctx.state: variables outside run may vanish or survive between calls.",
    `Actions have no network, no npm packages and ${CODE_LIMITS.cpuMs} ms of CPU. When the app needs outside data or a language model, fetch or think yourself and pass the result to an action.`,
    "Every member can read all of the state with get_state, viewers included: do not store secrets in it. Put finer rules (\"only the author may delete\") in run, using ctx.viewer.userId.",
    "To change the app (owner only): read_app_file, edit, then write_app_file with expectedVersion. It goes live at once for everyone, so say what will change first, and keep reading the state shapes that older versions wrote.",
  ].join("\n"),
  settingsSchema: z.object({}),
  tools: [listActions, callAction, getState, readFile, writeFile],
  // Nothing in D1: code and state live in the space's AppSpaceDO.
  deleteSpaceData: () => [],
  purgeSpaceData: (env, spaceId) => appStub(env, spaceId).purge(),
});
