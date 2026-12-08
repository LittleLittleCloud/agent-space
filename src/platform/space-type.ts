import type * as z from "zod/v4";

import type { Database } from "../db/client";
import type { Env } from "../env";
import type { Locale, Localized } from "../i18n";
import type { Role } from "./roles";

/** The space a tool runs against, with parsed settings. */
export type SpaceRecord = {
  id: string;
  type: string;
  name: string;
  timezone: string;
  /** Language for text the space shares (activity summaries, notifications). */
  locale: Locale;
  settings: Record<string, unknown>;
  seq: number;
};

/** Who is calling: always a member of the space; `via` is the agent client name or "Web". */
export type Actor = {
  userId: string;
  role: Role;
  displayName: string;
  via: string;
  connectionId: string | null;
};

export type ToolContext = {
  env: Env;
  db: Database;
  space: SpaceRecord;
  actor: Actor;
  now: Date;
};

export type ActivityRecord = {
  entityType: string;
  entityId: string;
  action: string;
  /** One line a person can read, e.g. "Dad logged a 120 ml formula bottle at 03:00". */
  summary: string;
  data?: { before?: unknown; after?: unknown; undoesSeq?: number };
  /** Send a push notification to the other members. */
  notify?: boolean;
};

/**
 * What a write tool hands back to the platform. The platform executes
 * `statements` atomically together with the seq increment, the activity row
 * and the idempotency record. A write tool never writes on its own.
 */
export type WritePlan<R = unknown> = {
  statements: D1PreparedStatement[];
  result: R;
  activity: ActivityRecord;
};

/**
 * A write tool that decides nothing should change (a dry run, or every row
 * already present) returns this instead: no statements, no seq increment,
 * no activity row, no idempotency record.
 */
export type NoWrite<R = unknown> = { noWrite: true; result: R };

type ToolBase<S extends z.ZodRawShape> = {
  /** Unprefixed tool name, e.g. "log_feed". Root MCP exposes it as "<type>_<name>". */
  name: string;
  title: string;
  description: string;
  input: S;
  minRole: Role;
};

export type ReadTool<S extends z.ZodRawShape = z.ZodRawShape> = ToolBase<S> & {
  kind: "read";
  run(ctx: ToolContext, input: z.infer<z.ZodObject<S>>): Promise<unknown>;
};

export type WriteTool<S extends z.ZodRawShape = z.ZodRawShape> = ToolBase<S> & {
  kind: "write";
  destructive?: boolean;
  /**
   * Optional per-tool authorization beyond minRole, e.g. "editing someone
   * else's record requires admin". Throw SpaceError("forbidden") to refuse.
   */
  plan(ctx: ToolContext, input: z.infer<z.ZodObject<S>>): Promise<WritePlan | NoWrite>;
};

/**
 * What an action tool hands back: its result and, when it changed something,
 * the activity to record. Unlike a write plan, the change already happened
 * outside D1 (e.g. a command ran on a machine), so it cannot be rolled back.
 */
export type ActionOutcome<R = unknown> = { result: R; activity: ActivityRecord | null };

/**
 * A tool whose effect lives outside the space's tables (a remote machine). The
 * platform checks minRole and idempotency, runs it, then records the activity
 * with the seq increment. A failed run throws and records nothing.
 */
export type ActionTool<S extends z.ZodRawShape = z.ZodRawShape> = ToolBase<S> & {
  kind: "action";
  destructive?: boolean;
  run(ctx: ToolContext, input: z.infer<z.ZodObject<S>>): Promise<ActionOutcome>;
};

export type SpaceTool = ReadTool<any> | WriteTool<any> | ActionTool<any>;

export type SpaceType = {
  id: string;
  /** Shown to people in the web app, in the viewer's locale. Agents see the English one. */
  displayName: Localized<string>;
  description: Localized<string>;
  /**
   * Strings the type's web panel uses, per locale. The platform hands the
   * viewer's set to the browser under `types.<id>`.
   */
  uiMessages?: Localized<Record<string, string>>;
  /**
   * Extra pages the type's web module renders next to the platform's
   * (home, activity, family & settings), e.g. ["trends"]. Each is served at
   * /spaces/:id/<view>, labelled by uiMessages `view.<view>`, and rendered by
   * public/types/<id>.js.
   */
  webViews?: readonly string[];
  /** Short guide returned by get_space so agents can map casual speech to tool arguments. */
  agentGuide: string;
  settingsSchema: z.ZodObject<z.ZodRawShape>;  tools: SpaceTool[];
  /** Statements that delete all of this type's rows for a space. */
  deleteSpaceData(env: Env, spaceId: string): D1PreparedStatement[];
};

export function defineSpaceType(type: SpaceType): SpaceType {
  const names = new Set<string>();
  for (const tool of type.tools) {
    if (!/^[a-z][a-z0-9_]*$/.test(tool.name)) throw new Error(`Invalid tool name ${type.id}.${tool.name}`);
    if (names.has(tool.name)) throw new Error(`Duplicate tool ${type.id}.${tool.name}`);
    if ("clientRequestId" in tool.input || "spaceId" in tool.input) {
      throw new Error(`${type.id}.${tool.name}: clientRequestId and spaceId are platform parameters`);
    }
    names.add(tool.name);
  }
  return type;
}
