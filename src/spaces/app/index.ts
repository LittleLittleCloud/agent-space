import * as z from "zod/v4";

import { formatSpaceTime } from "../../lib/time";
import { BLOB_KINDS } from "../../db/schema";
import { attachBlobs, blobUrl, claimBlobs, findReadableBlob, releaseBlobs } from "../../platform/blobs";
import { CODE_LIMITS } from "../../platform/code-runner";
import { FETCH_LIMITS } from "../../platform/outbound";
import { SpaceError } from "../../platform/errors";
import { iconRef, spaceIcon } from "../../platform/icon";
import { hasRole } from "../../platform/roles";
import { SCHEDULE_LIMITS } from "../../platform/schedule";
import { connectionsForCode } from "../../platform/service-connections";
import { type ActionTool, blobInput, defineSpaceType, type ReadTool, type ToolContext, withImages, type WriteTool } from "../../platform/space-type";
import { APP_FILES, type AppReply } from "./do";
import { STYLE_GUIDE } from "./page-style";
import { pollingWarning } from "./poll-check";
import { MAX_FAILURES, REMINDER_KIND, rescheduleSpace, scheduleStatuses, syncSchedules } from "./schedules";
import { APP_LIMITS } from "./state";
import { appStub } from "./stub";
import { appText, appUiMessages } from "./text";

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
  description: "The actions the user may call in this app, each with its description, the JSON Schema of its arguments, the hosts it contacts and, if it runs by itself, its schedule: the next run (null: paused after repeated failures until the owner publishes again), the last one and why it failed. Times are in the space's time zone. pageVersion is 0 while the app has no page. draft (owner only) is the number of the page's draft, 0 if there is none.",
  input: {},
  minRole: "viewer",
  async run(ctx) {
    const [app, statuses] = await Promise.all([appStub(ctx.env, ctx.space.id).info(), scheduleStatuses(ctx.env, ctx.space.id)]);
    const local = (at: Date | null) => at && formatSpaceTime(at, ctx.space.timezone);
    return {
      version: app.version,
      pageVersion: app.pageVersion,
      draft: ctx.actor.role === "owner" ? app.draft : 0,
      stateSeq: app.stateSeq,
      runsToday: app.runsToday,
      actions: app.actions
        .filter((a) => hasRole(ctx.actor.role, a.minRole))
        .map((a) => {
          const status = a.schedule ? statuses.get(a.name) : undefined;
          if (!status) return { ...a, schedule: null };
          return { ...a, schedule: { ...a.schedule, nextRunAt: local(status.nextRunAt), lastRunAt: local(status.lastRunAt), lastError: status.lastError } };
        }),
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
    const { result, changed, stateSeq } = unwrap(await appStub(ctx.env, ctx.space.id).callAction(ctx.space.id, input.action, args, viewer, ctx.space.timezone));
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

const readInput = { path, draft: z.boolean().optional().describe("index.html only: the draft instead of the live page.") };

const readFile: ReadTool<typeof readInput> = {
  kind: "read",
  name: "read_app_file",
  title: "Read the app's files",
  description: "The live source of one of the app's files (null if it has none), with the app's version. For actions.js also the connections the app may use with ctx.secret (name, hosts, account, scopes; never the secret).",
  input: readInput,
  minRole: "owner",
  async run(ctx, input) {
    const stub = appStub(ctx.env, ctx.space.id);
    const file = await stub.readFile(input.path);
    // What code may pass to ctx.secret. Only the owner reads it: nobody else writes code.
    if (input.path === "actions.js") return { path: input.path, ...file, connections: await connectionsForCode(ctx.env, ctx.space.id) };
    if (!input.draft) return { path: input.path, ...file };
    onlyPage(input.path);
    return { path: input.path, version: file.version, ...(await stub.readDraft()) };
  },
};

function onlyPage(file: string) {
  if (file !== "index.html") throw new SpaceError("invalid_input", "Only index.html can have a draft.");
}

/** The activity line of a file that went live. */
const publishedLine = (ctx: ToolContext, file: string, published: { version: number; actions: { name: string }[] }) => ({
  entityType: "file",
  entityId: file,
  action: "publish",
  summary: text(ctx).published(ctx.actor.displayName, file, published.version),
  data: { after: { version: published.version, actions: published.actions.map((a) => a.name) } },
});

const writeInput = {
  path,
  content: z.string().min(1).max(APP_LIMITS.pageBytes).describe("The whole file."),
  expectedVersion: z.number().int().min(0).optional().describe("The version read_app_file returned. Refused if someone published since."),
  draft: z.boolean().optional().describe("index.html only: keep it as a draft that only the owner can open, instead of publishing it. Replaces the last draft."),
};

/** Saved all the same; `warnings` tells the agent what to fix in the page. */
const pageWarnings = (html: string) => {
  const polling = pollingWarning(html);
  return polling ? { warnings: [polling] } : {};
};

const writeFile: ActionTool<typeof writeInput> = {
  kind: "action",
  name: "write_app_file",
  title: "Publish one of the app's files",
  description: "Replaces actions.js or index.html. It is live for every member as soon as this returns, unless it is a draft: then give the user previewUrl to look at, and publish it with publish_draft. actions.js is checked first: code that does not load is refused and the old version stays. If the result has warnings, the file was saved but needs fixing: fix it and write it again. Before writing code, read the guide in get_space: it has the format and everything an app can use, including shared state, file uploads (images, audio, PDF), actions that run on a schedule, push notifications and requests to outside sites.",
  input: writeInput,
  minRole: "owner",
  destructive: true,
  async run(ctx, input) {
    if (input.path === "index.html" && new TextEncoder().encode(input.content).length > APP_LIMITS.pageBytes) {
      throw new SpaceError("payload_too_large", `The page is larger than ${APP_LIMITS.pageBytes / 1024} KB.`);
    }
    if (input.draft) {
      onlyPage(input.path);
      const saved = unwrap(await appStub(ctx.env, ctx.space.id).saveDraft(input.content, ctx.actor.userId, input.expectedVersion ?? null));
      const previewUrl = new URL(`/spaces/${ctx.space.id}?draft`, ctx.env.APP_URL).toString();
      // Nothing changed for the members yet.
      return { result: { path: input.path, ...saved, previewUrl, ...pageWarnings(input.content) }, activity: null };
    }
    const published = unwrap(await appStub(ctx.env, ctx.space.id).publish(ctx.space.id, input.path, input.content, ctx.actor.userId, input.expectedVersion ?? null));
    if (input.path === "actions.js") {
      try {
        await syncSchedules(ctx.env, ctx.space, published.actions, ctx.now);
      } catch (error) {
        console.error("app schedules not saved", ctx.space.id, error);
        throw new SpaceError("unavailable", `Version ${published.version} of actions.js is live, but its schedules could not be saved. Publish it again.`, { version: published.version });
      }
    }
    return {
      result: { path: input.path, ...published, ...(input.path === "index.html" ? pageWarnings(input.content) : {}) },
      activity: publishedLine(ctx, input.path, published),
    };
  },
};

const draftInput = { draft: z.number().int().min(1).describe("The draft's number, from write_app_file or list_actions. Refused if there is a newer one.") };

const publishDraft: ActionTool<typeof draftInput> = {
  kind: "action",
  name: "publish_draft",
  title: "Publish the page's draft",
  description: "Makes the draft of index.html live for every member. Call it once the user has looked at the preview and agreed; they can also publish it there themselves.",
  input: draftInput,
  minRole: "owner",
  destructive: true,
  async run(ctx, input) {
    const published = unwrap(await appStub(ctx.env, ctx.space.id).publishDraft(input.draft, ctx.actor.userId));
    return { result: { path: "index.html", ...published }, activity: publishedLine(ctx, "index.html", published) };
  },
};

const fileInput = { file: blobInput({ kinds: BLOB_KINDS }) };

const uploadFile: WriteTool<typeof fileInput> = {
  kind: "write",
  name: "upload_file",
  title: "Upload a file for the app",
  description:
    "Stores an image, audio file or PDF and returns its fileId. Then pass that id to the app's action that takes a file (list_actions): a file no action keeps within 24 hours is deleted. For a file you cannot pass inline, the user can upload it on the app's own page.",
  input: fileInput,
  minRole: "member",
  async plan(ctx, input) {
    const { view } = await findReadableBlob(ctx.env, ctx.space.id, ctx.actor, input.file, "full");
    // Not a change to the space until an action uses it.
    return { noWrite: true, result: { fileId: view.blobId, kind: view.kind, mime: view.mime, bytes: view.bytes, width: view.width, height: view.height } };
  },
};

const getFile: ReadTool<{ fileId: z.ZodString }> = {
  kind: "read",
  name: "get_file",
  title: "See one of the app's files",
  description: "A file by the id the app's state or an action gave you. Images are shown to you; other kinds come as a url that members open in their browser while signed in.",
  input: { fileId: z.string() },
  minRole: "viewer",
  async run(ctx, input) {
    const { view } = await findReadableBlob(ctx.env, ctx.space.id, ctx.actor, input.fileId, "full");
    const result = {
      fileId: view.blobId, kind: view.kind, mime: view.mime, bytes: view.bytes, width: view.width, height: view.height,
      url: new URL(blobUrl(ctx.space.id, view.blobId, "full"), ctx.env.APP_URL).toString(),
    };
    return withImages(result, view.kind === "image" ? [{ blobId: view.blobId }] : []);
  },
};

const iconInput = {
  file: blobInput({ kinds: ["image"] }).optional(),
  fileId: z.string().optional().describe("Instead of file: an image the user uploaded (upload_file) that no action has kept."),
  remove: z.boolean().optional().describe("true: go back to the default icon."),
};

const setIcon: WriteTool<typeof iconInput> = {
  kind: "write",
  name: "set_icon",
  title: "Set the app's icon",
  description:
    "The small image shown next to the app's name in the list of spaces and the menus, for every member. Pass exactly one of file, fileId or remove. JPEG, PNG or WebP, not SVG; square, at least 128×128, one simple shape that still reads at 28 px, on a filled background so it works in light and dark mode. If you cannot pass an image, the user can choose one on the space's settings page.",
  input: iconInput,
  minRole: "admin",
  async plan(ctx, input) {
    if ([input.file, input.fileId, input.remove || undefined].filter((v) => v !== undefined).length !== 1) {
      throw new SpaceError("invalid_input", "Pass exactly one of file, fileId or remove.");
    }
    const ref = iconRef(ctx.space.id);
    const blobId = input.file ?? input.fileId;
    if (blobId === undefined && !(await spaceIcon(ctx.env, ctx.space.id))) return { noWrite: true, result: { icon: "default" } };
    if (blobId !== undefined) await claimBlobs(ctx, [blobId], { kinds: ["image"], max: 1 });
    const summary = blobId === undefined ? text(ctx).iconRemoved : text(ctx).iconSet;
    return {
      // The old icon goes first: a space has one at a time.
      statements: [...releaseBlobs(ctx, ref), ...(blobId === undefined ? [] : attachBlobs(ctx, [blobId], ref))],
      result: { icon: blobId === undefined ? "default" : "custom" },
      activity: { entityType: "icon", entityId: ctx.space.id, action: blobId === undefined ? "remove" : "set", summary: summary(ctx.actor.displayName) },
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
    `run(args, ctx) gets ctx.viewer ({ userId, name, role }), ctx.timezone (the space's, e.g. "Asia/Shanghai"; new Date() alone is UTC) and ctx.state: await get(key), set(key, value), delete(key), list(prefix, { limit }) → [{ key, value }]. Values are JSON, up to ${APP_LIMITS.valueBytes / 1024} KB each and ${APP_LIMITS.stateBytes / 1024 / 1024} MB in all. Keep lists as one key per item ("todo:<id>"), not one big array. An app may change ${APP_LIMITS.writesPerDay} values a day.`,
    "Actions run one at a time. If run throws, nothing it wrote is saved, and the message of the error is what the caller sees. Keep data only in ctx.state: variables outside run may vanish or survive between calls.",
    `An action that needs outside data lists the hosts: hosts: ["api.example.com"] next to description, then const res = await ctx.fetch("https://api.example.com/...", { method, headers, body }) inside run; res is a normal Response. Only https and the methods GET, HEAD, POST, PUT, PATCH and DELETE, exact host names (redirects must stay on listed hosts), text bodies. Up to ${FETCH_LIMITS.perCall} requests and ${CODE_LIMITS.networkWallMs / 1000} s per call, ${FETCH_LIMITS.responseBytes / 1024 / 1024} MB per response, ${APP_LIMITS.fetchesPerDay} requests a day. Other calls wait while one runs, so split long work over several calls and cache results in ctx.state. Members see which hosts an action contacts. A request that was sent is not undone when run throws.`,
    `An action can use an outside account the owner connected (Settings → Connections) and allowed for this app (the space's settings): headers: { authorization: \`Bearer \${ctx.secret("cloudflare-main")}\` }. ctx.secret returns a placeholder, never the secret; the platform puts the secret in a request header, only for that connection's hosts, which the action must also list in hosts. It works only in headers, not in the URL or body. read_app_file of actions.js lists the connections the app may use.`,
    `Actions have no other network access, no npm packages and ${CODE_LIMITS.cpuMs} ms of CPU (waiting for the network does not count). There is no language model: you run an action on the user's behalf, and you do the thinking and pass the result to an action.`,
    `An action can run by itself: schedule: { daily: "21:00" } (the space's time zone) or { everyMinutes: 60 } (a multiple of 5, ${SCHEDULE_LIMITS.minMinutes}–${SCHEDULE_LIMITS.maxMinutes}) next to description, on at most ${SCHEDULE_LIMITS.perApp} actions. It must work without arguments. Then ctx.viewer is null and ctx.scheduledFor is the planned time (a Date; null when someone calls the action). Runs start up to 5 minutes late; of several missed ones only the latest happens. Work out "today" from ctx.scheduledFor ?? new Date() with ctx.timezone. Members can also call it by hand, which is how to test it.`,
    `ctx.notify({ title, body }) in a scheduled run sends every member a push notification (title up to 80 characters, body up to 300) once the run succeeded; at most one per run, and nothing is sent when a person runs the action. After ${MAX_FAILURES} failures in a row a schedule pauses; list_actions shows the error, and publishing actions.js starts it again.`,
    "Files (images up to 20 MB, audio and PDF up to 10 MB): the page or upload_file stores one and gets an id; an action receives the id, calls await ctx.files.attach(id) to keep it and saves the id in ctx.state. A file not attached within 24 hours is deleted. await ctx.files.release(id) when its record is deleted (it can be attached again for 30 days); await ctx.files.get(id) returns { id, kind, mime, bytes, width, height } or null. Only the person who uploaded a file can attach it first; after that every member can see it. Actions never see a file's content.",
    `index.html is one self-contained page, up to ${APP_LIMITS.pageBytes / 1024} KB: inline <style> and <script>, its own images as data: URLs. It runs in a sandbox: nothing loads from the network (no CDN, fonts or fetch), and there is no localStorage, alert, confirm, popup or link to other sites.`,
    `The page talks to the app through window.app, ready before its scripts run: app.viewer ({ userId, name, role }) and app.locale; await app.call(action, args) returns the action's result or throws an Error with its message; await app.state({ keys: [...] }) or app.state({ prefix, limit }) returns { key: value }; app.onChange(fn) runs fn when anyone changed the state (within about a second, whoever did it, and once this page's own calls are done); never poll an action or app.state on a timer to find changes: every action call is a run, paid from the space owner's credit. Typical page: define render() using app.state, call it once, and pass it to app.onChange.`,
    'Files on the page: const file = await app.upload(input.files[0]) (a File or Blob, e.g. from <input type="file" accept="image/*">) returns { id, kind, mime, bytes, width, height }; pass file.id to an action that attaches it. await app.file(id) returns a URL for img.src or audio.src, app.file(id, { size: "thumb" }) a small one for image lists. A PDF cannot be shown inside the page: call app.open(id) directly in a click handler to open any file in a new tab.',
    ...STYLE_GUIDE,
    "Write the page for phones first, escape state before putting it in HTML (other members wrote it; prefer textContent), and hide controls the viewer's role cannot use.",
    "Publish actions.js before an index.html that needs its new actions.",
    "Every member can read all of the state with get_state, viewers included: do not store secrets in it (an API key belongs in actions.js, which only the owner can read). Put finer rules (\"only the author may delete\") in run, using ctx.viewer.userId.",
    "Let the user see a page before members do: write_app_file with draft: true, give them previewUrl, and publish_draft when they agree. If you can open the link in a browser where they are signed in, look at it yourself first, at phone width and in dark mode. Publish directly only for a small fix or when they ask. The draft uses the live actions and the real state, so its buttons change real data; publish actions.js first if the draft needs new actions, and keep the live page working with them.",
    "The app can have its own icon next to its name: set_icon (owner and admins). Offer one when you publish a new app.",
    "To change the app (owner only): read_app_file, edit, then write_app_file with expectedVersion. actions.js goes live at once for everyone, so say what will change first, and keep reading the state shapes that older versions wrote.",
  ].join("\n"),
  blobs: { kinds: BLOB_KINDS },
  settingsSchema: z.object({}),
  tools: [listActions, callAction, getState, uploadFile, getFile, readFile, writeFile, publishDraft, setIcon],
  // Code and state live in the space's AppSpaceDO.
  deleteSpaceData: (env, spaceId) => [env.DB.prepare("DELETE FROM app_schedule WHERE space_id = ?").bind(spaceId)],
  purgeSpaceData: (env, spaceId) => appStub(env, spaceId).purge(),
  onMemberRemoved: (env, spaceId, userId) => appStub(env, spaceId).disconnect(userId),
  onTimezoneChange: (env, space) => rescheduleSpace(env, space),
  reminderKinds: [{ id: REMINDER_KIND, label: { en: "Messages the app sends on a schedule", "zh-CN": "应用定时发送的消息" } }],
});
