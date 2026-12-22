import type * as z from "zod/v4";

import type { Database } from "../db/client";
import type { BlobKind } from "../db/schema";
import type { Env } from "../env";
import type { Locale, Localized } from "../i18n";
import type { ResultImage } from "./blobs";
import type { Role } from "./roles";

export {
  attachBlobs,
  blobInput,
  blobUrl,
  blobViews,
  claimBlobs,
  releaseBlobs,
  restoreBlobs,
  withImages,
  type BlobRefTarget,
  type BlobView,
} from "./blobs";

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

/** What read-only hooks get: a tool context without a caller (e.g. the reminder sweep). */
export type ReadContext = Omit<ToolContext, "actor">;

/**
 * A reminder a type wants pushed to the space's members. The platform stores
 * it once per (space, key), so returning the same key again never re-sends.
 */
export type ReminderDue = {
  /** Unique within the space, e.g. "month:2" or "daily:2026-11-24". */
  key: string;
  /** One of the type's reminderKinds; members can turn kinds off. */
  kind: string;
  dueAt: Date;
  /** Shared text: written in the space's locale. */
  title: string;
  body: string;
  /** Page to open, e.g. /spaces/:id/growth. */
  url: string;
};

export type ActivityRecord = {
  entityType: string;
  entityId: string;
  action: string;
  /** One line a person can read, e.g. "Dad logged a 120 ml formula bottle at 03:00". */
  summary: string;
  data?: {
    before?: unknown;
    after?: unknown;
    undoesSeq?: number;
    /** With notify: an image blob shown in the notification (thumbnail) and the page it opens. */
    push?: { imageBlobId?: string; path?: string };
  };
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
export type ActionOutcome<R = unknown> = { result: R; activity: ActivityRecord | null; images?: ResultImage[] };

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
  /**
   * Pages served like webViews but left out of the navigation, reached from links in the type's own
   * pages (e.g. the remote desktop of one machine, /spaces/:id/desktop?machine=…).
   */
  hiddenWebViews?: readonly string[];
  /**
   * Files members may upload to this space (see src/platform/blobs.ts).
   * Leave out for a type that stores no files: uploads are then refused.
   */
  blobs?: { kinds: readonly BlobKind[] };
  /** Short guide returned by get_space so agents can map casual speech to tool arguments. */
  agentGuide: string;
  settingsSchema: z.ZodObject<z.ZodRawShape>;  tools: SpaceTool[];
  /** Statements that delete all of this type's rows for a space. */
  deleteSpaceData(env: Env, spaceId: string): D1PreparedStatement[];
  /**
   * Optional: clears what a deleted space keeps outside D1 (a Durable Object).
   * Runs after the space is gone and is retried until it succeeds. Must be safe
   * to repeat, and on the id of a space of any other type: the type is no longer known.
   */
  purgeSpaceData?(env: Env, spaceId: string): Promise<void>;
  /**
   * Optional: statements that seed a new space's rows (e.g. a starter chart of
   * accounts). Run in the same batch that creates the space, so a space never
   * exists without them. They write no activity and do not bump seq.
   */
  initSpaceData?(env: Env, space: SpaceRecord, createdBy: string): D1PreparedStatement[];
  /**
   * Reminders due in (from, to]. Optional: types without reminders leave it
   * out. Read-only; may return the same key again (the platform dedups), and
   * is called by the platform's cron sweep, not by a member.
   */
  reminders?(ctx: ReadContext, window: { from: Date; to: Date }): Promise<ReminderDue[]>;
  /** Optional: the space's time zone changed; `space` has the new one. For types that store times computed from it. */
  onTimezoneChange?(env: Env, space: SpaceRecord): Promise<void>;
  /** Optional: someone was removed from the space or left it. For types that hold open connections; failing does not undo the removal. */
  onMemberRemoved?(env: Env, spaceId: string, userId: string): Promise<void>;
  /** The reminder kinds this type sends, so members can turn each off. */
  reminderKinds?: readonly { id: string; label: Localized<string> }[];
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
