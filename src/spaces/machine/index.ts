import { and, asc, eq, isNull } from "drizzle-orm";
import * as z from "zod/v4";

import { createDb } from "../../db/client";
import type { Env } from "../../env";
import { SpaceError } from "../../platform/errors";
import { recordMeters } from "../../platform/meter";
import { checkDesktop, checkMachineCall } from "../../platform/plans";
import { defineSpaceType, type ActionTool, type ReadTool, type ToolContext } from "../../platform/space-type";
import { DEFAULT_MACHINE_SETTINGS, MACHINE_BACKENDS, type CallResult, type HostInfo, type MachineMethod, type MachineSettings } from "./protocol";
import { machine } from "./schema";
import { mergeSettings } from "./settings";
import { machineText, type PowerAction } from "./text";
import { machineUiMessages } from "./ui-messages";

export { MachineDO } from "./do";

type MachineRow = typeof machine.$inferSelect;

export { machineSettingsSchema, mergeSettings } from "./settings";

export function settingsOf(row: Pick<MachineRow, "settings">): MachineSettings {
  return mergeSettings(DEFAULT_MACHINE_SETTINGS, JSON.parse(row.settings || "{}"));
}


export const machineStub = (env: Env, machineId: string) => env.MACHINE.get(env.MACHINE.idFromName(machineId));

/** The space's machines that have not been removed, oldest first. */
export async function listActiveMachines(env: Env, spaceId: string): Promise<MachineRow[]> {
  return createDb(env)
    .select()
    .from(machine)
    .where(and(eq(machine.spaceId, spaceId), isNull(machine.revokedAt)))
    .orderBy(asc(machine.recordedAt));
}

/** Picks the target machine: by id or name; else the only paired one; else an error listing them. */
async function resolveMachine(ctx: ToolContext, ref: string | undefined): Promise<MachineRow> {
  const machines = await listActiveMachines(ctx.env, ctx.space.id);
  const candidates = machines.map((m) => ({ id: m.id, name: m.name, paired: Boolean(m.pairedAt) }));
  if (ref) {
    const wanted = ref.trim().toLowerCase();
    const found = machines.find((m) => m.id === ref) ?? machines.filter((m) => m.name.toLowerCase() === wanted)[0];
    if (!found) throw new SpaceError("not_found", `No machine "${ref}" in this space.`, { candidates });
    return found;
  }
  const paired = machines.filter((m) => m.pairedAt);
  if (paired.length === 1) return paired[0]!;
  if (!paired.length) throw new SpaceError("not_found", "This space has no connected machine yet. The owner or an admin adds one on the space's web page.");
  throw new SpaceError("invalid_input", "This space has several machines; pass machine (its name or id).", { candidates });
}

/** Always possible and not counted: looking at the machine, and stopping what runs there. */
const UNCOUNTED: ReadonlySet<MachineMethod> = new Set<MachineMethod>(["status", "diagnose", "exec_kill"]);

/** Calls the connector through the machine's Durable Object; connector errors become SpaceErrors. */
async function callMachine(ctx: ToolContext, target: MachineRow, method: MachineMethod, params: Record<string, unknown>, timeoutMs: number) {
  if (!target.pairedAt) throw new SpaceError("unavailable", `"${target.name}" has not been set up yet: run the pairing command on that computer.`);
  // A running job's output can still be read when no new command is allowed (exec_output).
  if (!UNCOUNTED.has(method) && method !== "exec_output") await checkMachineCall(ctx.env, ctx.space.id, target.id);
  const started = Date.now();
  const outcome = (await machineStub(ctx.env, target.id).call(method, params, timeoutMs)) as CallResult;
  if (!UNCOUNTED.has(method) && (outcome.ok || outcome.error.code !== "machine_offline")) {
    await recordMeters(ctx.env, ctx.space.id, { add: { machine_calls: 1, machine_call_seconds: Math.round((Date.now() - started) / 1000) } });
  }
  if (outcome.ok) return outcome.result as Record<string, unknown>;
  const { code, message } = outcome.error;
  if (code === "machine_offline" || code === "timeout" || code === "container") throw new SpaceError("unavailable", message, { machine: target.name, reason: code });
  if (code === "not_found") throw new SpaceError("not_found", message);
  if (code === "busy") throw new SpaceError("conflict", message);
  throw new SpaceError("invalid_input", message, { reason: code });
}

const actorOf = (ctx: ToolContext) => ({ userId: ctx.actor.userId, displayName: ctx.actor.displayName, via: ctx.actor.via, connectionId: ctx.actor.connectionId });
const text = (ctx: ToolContext) => machineText[ctx.space.locale];

const machineRef = z.string().min(1).max(80).optional().describe("Machine name or id. Omit when the space has one machine.");
const jobId = z.string().regex(/^[a-z0-9-]{4,40}$/).describe("Job id returned by exec.");

/** Shared folders as the container sees them. */
const sharesOf = (info: HostInfo | null) => (info?.shares ?? []).map((s) => ({ path: `/shares/${s.name}`, write: s.write }));

function hostLine(info: HostInfo) {
  return [info.hostname, info.os, info.arch].filter(Boolean).join(" · ");
}

const status: ReadTool<{ machine: typeof machineRef }> = {
  kind: "read",
  name: "status",
  title: "Machine status",
  description:
    "Without machine: every machine in the space with whether it is online, whether computer / browser use is on (\"host\", \"vm\" or \"container\", null when off), whether it has a remote desktop (desktop: \"container\") and what it may use (limits: the work container's memory and CPUs when scope is \"container\", shared with other work on that computer; the whole computer when \"host\"); sameComputerAs lists the other machines of this space on the same computer, which share its memory, CPUs and GPU. With machine: also host.disk (MB: the image, home volume and shared folder it takes, and the computer's free space), the work container's state, host load, the jobs that are running, and who is watching the remote desktop or has taken over its mouse and keyboard.",
  input: { machine: machineRef },
  minRole: "viewer",
  async run(ctx, input) {
    if (!input.machine) {
      const machines = await listActiveMachines(ctx.env, ctx.space.id);
      const hosts = new Map(machines.map((m) => [m.id, m.hostInfo ? (JSON.parse(m.hostInfo) as HostInfo) : null]));
      // Machines on one computer (msc 0.27+ instances) share its memory, CPUs and GPU.
      const sameComputer = (id: string) => {
        const key = hosts.get(id)?.computerKey;
        return key ? machines.filter((o) => o.id !== id && hosts.get(o.id)?.computerKey === key).map((o) => o.name) : [];
      };
      return {
        machines: await Promise.all(
          machines.map(async (m) => {
            const live = m.pairedAt ? await machineStub(ctx.env, m.id).status() : { online: false };
            const host = hosts.get(m.id) ?? null;
            const neighbours = sameComputer(m.id);
            return {
              id: m.id, name: m.name, paired: Boolean(m.pairedAt), online: live.online, host: host ? hostLine(host) : null, shares: sharesOf(host), settings: settingsOf(m),
              computer: host?.computer ?? null, browser: host?.browser ?? null, desktop: host?.desktop ?? null,
              limits: host?.limits ?? null,
              ...(neighbours.length ? { sameComputerAs: neighbours } : {}),
            };
          }),
        ),
      };
    }
    const target = await resolveMachine(ctx, input.machine);
    const live = target.pairedAt ? await machineStub(ctx.env, target.id).status() : { online: false };
    const base = { id: target.id, name: target.name, paired: Boolean(target.pairedAt), online: live.online, host: target.hostInfo ? (JSON.parse(target.hostInfo) as HostInfo) : null, settings: settingsOf(target) };
    if (!live.online) return { machine: base };
    const desktop = base.host?.desktop ? await desktopNow(ctx, target) : undefined;
    return { machine: base, ...(desktop ? { desktop } : {}), live: await callMachine(ctx, target, "status", {}, 15_000) };
  },
};

const execInput = {
  machine: machineRef,
  command: z.string().min(1).max(16_000).describe("A bash command line. Runs as a non-root user in the machine's work container, in /workspace unless cwd says otherwise (on a machine whose backend is host: directly on that computer as its user, in its shared folder; when host.os is Windows the command is PowerShell 7, not bash). Folders the owner shared are under /shares/<name> (see status; read-only unless marked write). No TTY or stdin: use non-interactive flags (-y)."),
  cwd: z.string().max(500).optional().describe("Directory to run in, relative to /workspace (or absolute inside the container)."),
  wait: z.number().int().min(0).max(60).optional().describe("Seconds to wait for the command to finish (default 30). If it is still running then, it keeps running as a background job and you get its jobId: read more with exec_output. 0 = start in the background."),
};

const exec: ActionTool<typeof execInput> = {
  kind: "action",
  name: "exec",
  title: "Run a command on the machine",
  description:
    "Runs a shell command in the machine's sandboxed work container (only /workspace, the machine's shared folder, is visible from the host), or, when status shows backend host, directly on that computer (a VM or dedicated computer). Returns stdout+stderr and the exit code when it finishes within wait; otherwise returns status running with a jobId and the output so far, and the job keeps running. The other members get a notification when such a job finishes.",
  input: execInput,
  minRole: "member",
  destructive: true,
  async run(ctx, input) {
    const target = await resolveMachine(ctx, input.machine);
    const wait = input.wait ?? 30;
    const result = await callMachine(ctx, target, "exec", { command: input.command, cwd: input.cwd ?? null, wait, actor: actorOf(ctx) }, (wait + 15) * 1000);
    return {
      result: { machine: target.name, ...result },
      activity: {
        entityType: "job",
        entityId: `${target.id}/${String(result.jobId ?? "")}`,
        action: "exec",
        summary: text(ctx).exec(ctx.actor.displayName, target.name, input.command),
        data: { after: { machineId: target.id, jobId: result.jobId, command: input.command.slice(0, 500), cwd: input.cwd ?? null } },
      },
    };
  },
};

const execOutput: ReadTool<{ machine: typeof machineRef; jobId: typeof jobId; offset: z.ZodOptional<z.ZodNumber>; wait: z.ZodOptional<z.ZodNumber>; maxBytes: z.ZodOptional<z.ZodNumber> }> = {
  kind: "read",
  name: "exec_output",
  title: "Read a job's output",
  description:
    "Reads a background job's output from offset (bytes; pass the nextOffset you got last time) and its status. Waits up to wait seconds (default 20) for new output or for the job to end, so you can call it in a loop. Very long output keeps only its tail; skipped tells you how many bytes were dropped.",
  input: {
    machine: machineRef,
    jobId,
    offset: z.number().int().min(0).optional(),
    wait: z.number().int().min(0).max(20).optional(),
    maxBytes: z.number().int().min(1024).max(262_144).optional(),
  },
  minRole: "member",
  async run(ctx, input) {
    const target = await resolveMachine(ctx, input.machine);
    // Waiting is what costs: without commands left, only what is there already.
    const allowed = await checkMachineCall(ctx.env, ctx.space.id, target.id).then(() => true, () => false);
    const wait = allowed ? (input.wait ?? 20) : 0;
    const result = await callMachine(
      ctx,
      target,
      "exec_output",
      { jobId: input.jobId, offset: input.offset ?? 0, wait, maxBytes: input.maxBytes ?? 65_536 },
      (wait + 15) * 1000,
    );
    return { machine: target.name, ...result };
  },
};

const execKill: ActionTool<{ machine: typeof machineRef; jobId: typeof jobId }> = {
  kind: "action",
  name: "exec_kill",
  title: "Stop a background job",
  description: "Stops a running job (SIGTERM, then SIGKILL after 5 s).",
  input: { machine: machineRef, jobId },
  minRole: "member",
  destructive: true,
  async run(ctx, input) {
    const target = await resolveMachine(ctx, input.machine);
    const result = await callMachine(ctx, target, "exec_kill", { jobId: input.jobId }, 20_000);
    return {
      result: { machine: target.name, ...result },
      activity: {
        entityType: "job",
        entityId: `${target.id}/${input.jobId}`,
        action: "kill",
        summary: text(ctx).kill(ctx.actor.displayName, target.name, input.jobId),
      },
    };
  },
};

const diagnose: ReadTool<{ machine: typeof machineRef }> = {
  kind: "read",
  name: "diagnose",
  title: "Diagnose a machine",
  description:
    "Checks why a machine misbehaves: Docker, the work container (can it run a command, reach the network, see the GPU), shared folders, disk space, the server connection and recent connector log lines. Each check has status ok/warn/fail, a detail and, when not ok, a hint for the owner. Works offline too: then it reports what the server knows (last seen, connector version) and what to check on the computer.",
  input: { machine: machineRef },
  minRole: "member",
  async run(ctx, input) {
    const target = await resolveMachine(ctx, input.machine);
    const host = target.hostInfo ? (JSON.parse(target.hostInfo) as HostInfo) : null;
    const known = {
      id: target.id,
      name: target.name,
      paired: Boolean(target.pairedAt),
      host,
      settings: settingsOf(target),
      lastSeenAt: target.lastSeenAt?.getTime() ?? null,
    };
    if (!target.pairedAt) {
      return { machine: known, online: false, summary: "Not paired yet.", hints: ["The owner runs the pairing command from the space page on that computer, or enters the code the connector shows."] };
    }
    const live = await machineStub(ctx.env, target.id).status();
    if (!live.online) {
      return {
        machine: known,
        online: false,
        summary: "The connector is not connected.",
        hints: [
          "The computer may be asleep, shut down or offline.",
          "On the computer, run: msc doctor (or open msc and pick Doctor).",
          "If the connector was never updated from the npx version, reinstall it with the command on the space page.",
        ],
      };
    }
    known.lastSeenAt = live.lastHeartbeatAt ?? live.connectedAt;
    try {
      return { machine: known, online: true, ...(await callMachine(ctx, target, "diagnose", {}, 60_000)) };
    } catch (error) {
      if (error instanceof SpaceError && error.details?.reason === "unsupported") {
        return { machine: known, online: true, summary: "This connector is too old to diagnose itself.", hints: ["Reinstall the connector with the command on the space page; it then also offers msc doctor."] };
      }
      throw error;
    }
  },
};

const POWER_ACTIONS = ["reboot", "shutdown", "sleep", "lock"] as const satisfies readonly PowerAction[];

const power: ActionTool<{ machine: typeof machineRef; action: z.ZodEnum<{ [K in PowerAction]: K }>; confirm: z.ZodLiteral<true> }> = {
  kind: "action",
  name: "power",
  title: "Restart, shut down, sleep or lock the machine",
  description:
    "In container mode (status: settings.backend docker) it acts on the machine's work container only, never the computer: reboot restarts the container and shutdown stops it (it starts again on the next exec, computer or browser call or remote desktop); sleep and lock aren't available. In host mode (backend host) it acts on the computer itself: after shutdown or sleep the machine stays offline until someone wakes it there. Confirm with the user first and pass confirm: true. Running jobs end on reboot and shutdown. Owner or admin only.",
  input: { machine: machineRef, action: z.enum(POWER_ACTIONS), confirm: z.literal(true).describe("Must be true: the user confirmed.") },
  minRole: "admin",
  destructive: true,
  async run(ctx, input) {
    const target = await resolveMachine(ctx, input.machine);
    const result = await callMachine(ctx, target, "power", { action: input.action }, 20_000);
    return {
      result: { machine: target.name, action: input.action, ...result },
      activity: {
        entityType: "machine",
        entityId: target.id,
        action: `power_${input.action}`,
        summary: text(ctx).power(ctx.actor.displayName, target.name, input.action),
        notify: true,
      },
    };
  },
};

/** Screenshot image from a connector answer, as an inline MCP image; the JSON result keeps only its size. */
function splitScreenshot(result: Record<string, unknown>) {
  const { image, ...rest } = result as { image?: { data?: unknown; mimeType?: unknown } } & Record<string, unknown>;
  const images = image && typeof image.data === "string" && typeof image.mimeType === "string" ? [{ inline: { data: image.data, mimeType: image.mimeType } }] : [];
  return { rest, images };
}

const COMPUTER_ACTIONS = [
  "screenshot",
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "mouse_move",
  "left_click_drag",
  "scroll",
  "type",
  "key",
  "cursor_position",
] as const;
const coordinate = z.tuple([z.number().int().min(0).max(10_000), z.number().int().min(0).max(10_000)]);

const computerInput = {
  machine: machineRef,
  action: z.enum(COMPUTER_ACTIONS),
  coordinate: coordinate.optional().describe("[x, y] in screenshot pixels: where to click, move, scroll, or where a drag ends."),
  start_coordinate: coordinate.optional().describe("left_click_drag: where the drag starts."),
  text: z.string().min(1).max(4000).optional().describe('type: the text to type. key: a key or combination, e.g. "enter", "cmd+s", "ctrl+shift+t".'),
  scroll_direction: z.enum(["up", "down", "left", "right"]).optional(),
  scroll_amount: z.number().int().min(1).max(30).optional().describe("Wheel clicks (default 3)."),
};

/** Turns Anthropic-style computer-use input into the connector's computer method. */
function computerParams(input: z.infer<z.ZodObject<typeof computerInput>>): Record<string, unknown> {
  const need = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new SpaceError("invalid_input", `${input.action} needs ${what}.`);
    return value;
  };
  const at = () => {
    const [x, y] = need(input.coordinate, "coordinate");
    return { x, y };
  };
  switch (input.action) {
    case "screenshot":
      return { action: "screenshot" };
    case "cursor_position":
      return { action: "cursor_position" };
    case "left_click":
    case "right_click":
    case "middle_click":
      return { action: "click", ...at(), button: input.action.split("_")[0], count: 1 };
    case "double_click":
      return { action: "click", ...at(), button: "left", count: 2 };
    case "triple_click":
      return { action: "click", ...at(), button: "left", count: 3 };
    case "mouse_move":
      return { action: "move", ...at() };
    case "left_click_drag": {
      const [x, y] = need(input.start_coordinate, "start_coordinate");
      const to = at();
      return { action: "drag", x, y, toX: to.x, toY: to.y };
    }
    case "scroll": {
      const amount = input.scroll_amount ?? 3;
      const direction = need(input.scroll_direction, "scroll_direction");
      const dx = direction === "left" ? -amount : direction === "right" ? amount : 0;
      const dy = direction === "up" ? -amount : direction === "down" ? amount : 0;
      return { action: "scroll", ...at(), dx, dy };
    }
    case "type":
      return { action: "type", text: need(input.text, "text") };
    case "key":
      return { action: "key", keys: need(input.text, "text") };
  }
}

/** Who watches the remote desktop now, and who took over its mouse and keyboard. */
async function desktopNow(ctx: ToolContext, target: MachineRow) {
  const state = await machineStub(ctx.env, target.id).desktopState();
  return {
    viewers: state.sessions.map((s) => ({ name: s.displayName, since: new Date(s.since).toISOString() })),
    controlledBy: state.control ? { name: state.control.displayName, since: new Date(state.control.since).toISOString() } : null,
    link: desktopLink(ctx, target),
  };
}

const desktopLink = (ctx: ToolContext, target: MachineRow) => `${ctx.env.APP_URL.replace(/\/$/, "")}/spaces/${ctx.space.id}/desktop?machine=${target.id}`;

const computer: ActionTool<typeof computerInput> = {
  kind: "action",
  name: "computer",
  title: "Use the computer's screen, mouse and keyboard",
  description:
    "Controls the desktop of a machine where computer use is on (status shows host.computer): always in a container-mode machine's work container, and on the real computer only where its owner turned it on there (host mode). Take a screenshot first; coordinates are pixels in that screenshot. Acts on the real computer (host), the machine's VM, or the desktop in its work container (container), as host.computer says. While a person has taken over the remote desktop, mouse and keyboard actions are refused (screenshots still work). Owner or admin only. Each screenshot comes back as an image.",
  input: computerInput,
  minRole: "admin",
  destructive: true,
  async run(ctx, input) {
    const target = await resolveMachine(ctx, input.machine);
    const params = computerParams(input);
    if (params.action !== "screenshot" && params.action !== "cursor_position" && target.hostInfo && (JSON.parse(target.hostInfo) as HostInfo).desktop) {
      const { control } = await machineStub(ctx.env, target.id).desktopState();
      if (control) throw new SpaceError("conflict", `${control.displayName} has taken over this desktop's mouse and keyboard. Wait until they hand it back (status shows controlledBy), or take screenshots meanwhile.`, { controlledBy: control.displayName });
    }
    const result = await callMachine(ctx, target, "computer", { ...params, actor: actorOf(ctx) }, 45_000);
    const { rest, images } = splitScreenshot(result);
    return { result: { machine: target.name, action: input.action, ...rest }, activity: null, images };
  },
};

const desktopInput = {
  machine: machineRef,
  reason: z.string().min(1).max(200).optional().describe('Why a person is needed, e.g. "Sign in to GitHub"; shown to the members in the activity feed.'),
};

const desktop: ActionTool<typeof desktopInput> = {
  kind: "action",
  name: "desktop",
  title: "Hand the remote desktop to a person",
  description:
    "Returns the link to a machine's remote desktop (when status shows desktop: \"container\"): members open it in their browser to watch the same screen the computer tool acts on; owners and admins can take over the mouse and keyboard there. Use it when a person must do a step themselves (signing in, a captcha): pass reason, give the user the link, and wait; take a screenshot once they say they are done. The link is not a credential: it asks the person to sign in.",
  input: desktopInput,
  minRole: "member",
  async run(ctx, input) {
    const target = await resolveMachine(ctx, input.machine);
    const host = target.hostInfo ? (JSON.parse(target.hostInfo) as HostInfo) : null;
    if (host?.desktop !== "container") {
      throw new SpaceError("unavailable", `"${target.name}" has no remote desktop. It comes with container mode: the person at that computer runs msc set mode container (it needs Docker and msc 0.24 or later).`);
    }
    await checkDesktop(ctx.env, ctx.space.id, target.id);
    const now = await desktopNow(ctx, target);
    const t = text(ctx);
    const summary = input.reason ? t.desktopHandoff(ctx.actor.displayName, target.name, input.reason) : t.desktopShared(ctx.actor.displayName, target.name);
    return {
      result: { machine: target.name, ...now },
      activity: { entityType: "machine", entityId: target.id, action: "desktop_link", summary, notify: Boolean(input.reason) },
    };
  },
};

const BROWSER_ACTIONS = ["open", "goto", "snapshot", "click", "fill", "wait", "screenshot", "evaluate", "handoff", "finish"] as const;

const browserInput = {
  machine: machineRef,
  action: z.enum(BROWSER_ACTIONS),
  url: z.string().url().max(4000).optional().describe("open (optional) and goto: the address."),
  target: z.string().min(1).max(1000).optional().describe('click and fill: an element ref from the last snapshot ("@21") or a CSS selector.'),
  value: z.string().max(20_000).optional().describe("fill: the text to put in."),
  selector: z.string().min(1).max(1000).optional().describe('wait: a CSS selector or "text=…" to wait for.'),
  timeout_ms: z.number().int().min(100).max(50_000).optional().describe("wait: how long, in milliseconds (default 10000)."),
  full: z.boolean().optional().describe("snapshot: the whole page instead of what is in view."),
  expression: z.string().min(1).max(20_000).optional().describe("evaluate: a JavaScript expression run inside the page; its JSON value is returned."),
};

const browser: ActionTool<typeof browserInput> = {
  kind: "action",
  name: "browser",
  title: "Browse the web in the machine's browser",
  description:
    "Drives a browser on a machine where it is on (status shows host.browser). \"host\": an ego lite Space in the owner's real browser, with their logins. \"container\": Chrome on the desktop in the machine's work container (sandboxed; its own logins, kept across restarts), which members watch on the remote desktop. open starts or resumes it; snapshot returns the page as structured text with element refs (@21) to click or fill; refs are only valid for the page state they came from, so snapshot again after the page changes. handoff leaves it to a person (sign-in, captcha): in the container it returns the remote desktop link to give the user, then wait for them. finish closes the agent's pages. Owner or admin only.",
  input: browserInput,
  minRole: "admin",
  destructive: true,
  async run(ctx, input) {
    const target = await resolveMachine(ctx, input.machine);
    const need = <T>(value: T | undefined, what: string): T => {
      if (value === undefined) throw new SpaceError("invalid_input", `${input.action} needs ${what}.`);
      return value;
    };
    // A person takes over on the remote desktop, unless it is the owner's own browser.
    if (input.action === "handoff" && target.hostInfo && (JSON.parse(target.hostInfo) as HostInfo).browser === "container") await checkDesktop(ctx.env, ctx.space.id, target.id);
    const params: Record<string, unknown> = { action: input.action, actor: actorOf(ctx) };
    if (input.action === "open" && input.url) params.url = input.url;
    if (input.action === "goto") params.url = need(input.url, "url");
    if (input.action === "click" || input.action === "fill") params.target = need(input.target, "target");
    if (input.action === "fill") params.value = input.value ?? "";
    if (input.action === "wait") Object.assign(params, { selector: need(input.selector, "selector"), timeoutMs: input.timeout_ms ?? 10_000 });
    if (input.action === "snapshot") params.full = input.full ?? false;
    if (input.action === "evaluate") params.expression = need(input.expression, "expression");
    const timeout = input.action === "wait" ? (input.timeout_ms ?? 10_000) + 45_000 : 90_000;
    const result = await callMachine(ctx, target, "browser", params, timeout);
    const { rest, images } = splitScreenshot(result);
    // In the container the person takes over on the remote desktop: hand out its link, and tell the members.
    if (input.action === "handoff" && (rest as { where?: unknown }).where === "container") {
      const summary = text(ctx).desktopHandoff(ctx.actor.displayName, target.name, text(ctx).browserHandoffReason);
      return {
        result: { machine: target.name, action: input.action, ...rest, desktop: desktopLink(ctx, target) },
        activity: { entityType: "machine", entityId: target.id, action: "desktop_link", summary, notify: true },
        images,
      };
    }
    return { result: { machine: target.name, action: input.action, ...rest }, activity: null, images };
  },
};

export const machineSpace = defineSpaceType({
  id: "machine",
  displayName: { en: "Shared computer", "zh-CN": "共享电脑" },
  description: {
    en: "Let the members' agents run commands on a computer of yours, inside a sandboxed container with one shared folder.",
    "zh-CN": "让成员的 agent 在你的电脑上执行命令：命令跑在一个加固的容器里，只能看到一个专属目录。",
  },
  uiMessages: machineUiMessages,
  agentGuide: [
    "Each machine is a computer the space owner or an admin added. Commands run in a sandboxed Linux container on it (bash, git, Python, Node, ripgrep), not on the host. /workspace is the machine's own folder on the host; folders the owner chose to share are under /shares/<name> (status lists them; most are read-only).",
    "Use exec for everything you would do over SSH: read files with cat/sed/rg, edit with heredocs or sed, install packages with pip/npm into /workspace or your home. Keep commands non-interactive.",
    "Long tasks: exec returns status running and a jobId after wait seconds; poll exec_output with the returned nextOffset until status is exited. Tell the user the job id; they get a notification when it ends.",
    "status shows whether a machine is online. power (owner or admin) restarts, shuts down, sleeps or locks the host: always confirm with the user first.",
    "If a call fails with unavailable, the machine is offline (asleep, shut down or its connector stopped); say so instead of retrying in a loop.",
    "A machine's settings are chosen at that computer and only shown here. Its mode (backend docker = container mode, host = host mode) says where the work happens; if the user wants something changed, tell them the person at the computer runs msc set mode container|host, msc set network|gpu on|off (container mode), or msc set shell|computer|browser on|off (host mode).",
    "A machine whose settings say backend host has no container: commands run directly on that computer (usually a VM or a dedicated computer) as its user, starting in its shared folder, with the host's own tools and paths. When host.os is Windows, commands are PowerShell 7 (pwsh) scripts, not bash: use PowerShell syntax and Windows paths. It runs commands only while the person at that computer has shell on (msc set shell on; settings.shell false means it is off, and exec says so): such a machine may lend only its screen or browser.",
    "When commands fail for reasons outside the command itself (container not available, no network, no GPU), call diagnose and pass its hints on to the owner.",
    "A machine with desktop: \"container\" in status (container mode) has a desktop inside its work container: computer acts on it (host.computer is \"container\"), and members can watch it live from the link the desktop tool returns. When a step needs a person (signing in, a captcha), call desktop with a reason, give the user the link and wait for them; while they have taken over, computer refuses mouse and keyboard actions. There, host.browser is \"container\" too: browser drives Chrome on that same desktop (the first browser call on a computer may answer that Chrome is still downloading; try again in a minute): prefer it to computer for web pages, and use browser handoff (it returns the same link) when a person must step in.",
    "computer and browser (owner or admin) work in a container-mode machine's container, and in host mode only where the person at that computer turned them on there; status shows host.computer / host.browser (\"host\" = the real computer, \"vm\" = inside a VM, \"container\" = the work container's desktop). On the host they act with the owner's own screen, files and logins: say what you are about to do, take a screenshot or snapshot before acting, and stop to ask before sending, buying, deleting or signing in. If one answers that it is off, tell the user the owner can turn it on with msc set computer on or msc set browser on (host mode).",
  ].join("\n"),
  settingsSchema: z.object({}),
  tools: [status, exec, execOutput, execKill, power, diagnose, computer, desktop, browser],
  hiddenWebViews: ["desktop"],
  deleteSpaceData: (env, spaceId) => [env.DB.prepare("DELETE FROM machine WHERE space_id = ?").bind(spaceId)],
});
