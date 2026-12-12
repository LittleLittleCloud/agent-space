import { and, asc, eq, isNull } from "drizzle-orm";
import * as z from "zod/v4";

import { createDb } from "../../db/client";
import type { Env } from "../../env";
import { SpaceError } from "../../platform/errors";
import { defineSpaceType, type ActionTool, type ReadTool, type ToolContext } from "../../platform/space-type";
import { DEFAULT_MACHINE_SETTINGS, MACHINE_BACKENDS, type CallResult, type HostInfo, type MachineMethod, type MachineSettings } from "./protocol";
import { machine } from "./schema";
import { machineText, type PowerAction } from "./text";
import { machineUiMessages } from "./ui-messages";

export { MachineDO } from "./do";

type MachineRow = typeof machine.$inferSelect;

export const machineSettingsSchema = z.object({ network: z.boolean(), gpu: z.boolean(), backend: z.enum(MACHINE_BACKENDS) }).partial();

export function settingsOf(row: Pick<MachineRow, "settings">): MachineSettings {
  return mergeSettings(DEFAULT_MACHINE_SETTINGS, JSON.parse(row.settings || "{}"));
}

/** Applies a partial patch (unknown keys and wrong types ignored) on top of complete settings. */
export function mergeSettings(current: MachineSettings, patch: unknown): MachineSettings {
  const parsed = machineSettingsSchema.safeParse(patch);
  const p = parsed.success ? parsed.data : {};
  return { network: p.network ?? current.network, gpu: p.gpu ?? current.gpu, backend: p.backend ?? current.backend };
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
  if (!paired.length) throw new SpaceError("not_found", "This space has no connected machine yet. The owner adds one on the space's web page.");
  throw new SpaceError("invalid_input", "This space has several machines; pass machine (its name or id).", { candidates });
}

/** Calls the connector through the machine's Durable Object; connector errors become SpaceErrors. */
async function callMachine(ctx: ToolContext, target: MachineRow, method: MachineMethod, params: Record<string, unknown>, timeoutMs: number) {
  if (!target.pairedAt) throw new SpaceError("unavailable", `"${target.name}" has not been set up yet: run the pairing command on that computer.`);
  const outcome = (await machineStub(ctx.env, target.id).call(method, params, timeoutMs)) as CallResult;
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
    "Without machine: every machine in the space with whether it is online. With machine: also the work container's state, host load and the jobs that are running.",
  input: { machine: machineRef },
  minRole: "viewer",
  async run(ctx, input) {
    if (!input.machine) {
      const machines = await listActiveMachines(ctx.env, ctx.space.id);
      return {
        machines: await Promise.all(
          machines.map(async (m) => {
            const live = m.pairedAt ? await machineStub(ctx.env, m.id).status() : { online: false };
            const host = m.hostInfo ? (JSON.parse(m.hostInfo) as HostInfo) : null;
            return { id: m.id, name: m.name, paired: Boolean(m.pairedAt), online: live.online, host: host ? hostLine(host) : null, shares: sharesOf(host), settings: settingsOf(m) };
          }),
        ),
      };
    }
    const target = await resolveMachine(ctx, input.machine);
    const live = target.pairedAt ? await machineStub(ctx.env, target.id).status() : { online: false };
    const base = { id: target.id, name: target.name, paired: Boolean(target.pairedAt), online: live.online, host: target.hostInfo ? (JSON.parse(target.hostInfo) as HostInfo) : null, settings: settingsOf(target) };
    if (!live.online) return { machine: base };
    return { machine: base, live: await callMachine(ctx, target, "status", {}, 15_000) };
  },
};

const execInput = {
  machine: machineRef,
  command: z.string().min(1).max(16_000).describe("A bash command line. Runs as a non-root user in the machine's work container, in /workspace unless cwd says otherwise. Folders the owner shared are under /shares/<name> (see status; read-only unless marked write). No TTY or stdin: use non-interactive flags (-y)."),
  cwd: z.string().max(500).optional().describe("Directory to run in, relative to /workspace (or absolute inside the container)."),
  wait: z.number().int().min(0).max(60).optional().describe("Seconds to wait for the command to finish (default 30). If it is still running then, it keeps running as a background job and you get its jobId: read more with exec_output. 0 = start in the background."),
};

const exec: ActionTool<typeof execInput> = {
  kind: "action",
  name: "exec",
  title: "Run a command on the machine",
  description:
    "Runs a shell command in the machine's sandboxed work container (only /workspace, the machine's shared folder, is visible from the host). Returns stdout+stderr and the exit code when it finishes within wait; otherwise returns status running with a jobId and the output so far, and the job keeps running. The other members get a notification when such a job finishes.",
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
    const wait = input.wait ?? 20;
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
          "On the computer, run: agent-space-connector doctor (or open agent-space-connector and pick Doctor).",
          "If the connector was never updated from the npx version, reinstall it with the command on the space page.",
        ],
      };
    }
    try {
      return { machine: known, online: true, ...(await callMachine(ctx, target, "diagnose", {}, 60_000)) };
    } catch (error) {
      if (error instanceof SpaceError && error.details?.reason === "unsupported") {
        return { machine: known, online: true, summary: "This connector is too old to diagnose itself.", hints: ["Reinstall the connector with the command on the space page; it then also offers agent-space-connector doctor."] };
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
    "Acts on the host computer itself, not the container. Confirm with the user first and pass confirm: true. Running jobs end on reboot and shutdown; after shutdown or sleep the machine stays offline until someone wakes it locally. Owner only.",
  input: { machine: machineRef, action: z.enum(POWER_ACTIONS), confirm: z.literal(true).describe("Must be true: the user confirmed.") },
  minRole: "owner",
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

export const machineSpace = defineSpaceType({
  id: "machine",
  displayName: { en: "Shared computer", "zh-CN": "共享电脑" },
  description: {
    en: "Let the members' agents run commands on a computer of yours, inside a sandboxed container with one shared folder.",
    "zh-CN": "让成员的 agent 在你的电脑上执行命令：命令跑在一个加固的容器里，只能看到一个专属目录。",
  },
  uiMessages: machineUiMessages,
  agentGuide: [
    "Each machine is a computer the space owner added. Commands run in a sandboxed Linux container on it (bash, git, Python, Node, ripgrep), not on the host. /workspace is the machine's own folder on the host; folders the owner chose to share are under /shares/<name> (status lists them; most are read-only).",
    "Use exec for everything you would do over SSH: read files with cat/sed/rg, edit with heredocs or sed, install packages with pip/npm into /workspace or your home. Keep commands non-interactive.",
    "Long tasks: exec returns status running and a jobId after wait seconds; poll exec_output with the returned nextOffset until status is exited. Tell the user the job id; they get a notification when it ends.",
    "status shows whether a machine is online. power (owner only) restarts, shuts down, sleeps or locks the host: always confirm with the user first.",
    "If a call fails with unavailable, the machine is offline (asleep, shut down or its connector stopped); say so instead of retrying in a loop.",
    "When commands fail for reasons outside the command itself (container not available, no network, no GPU), call diagnose and pass its hints on to the owner.",
  ].join("\n"),
  settingsSchema: z.object({}),
  tools: [status, exec, execOutput, execKill, power, diagnose],
  deleteSpaceData: (env, spaceId) => [env.DB.prepare("DELETE FROM machine WHERE space_id = ?").bind(spaceId)],
});
