import { env as workerEnv } from "cloudflare:workers";
import type { Env } from "../env";
import type { SpaceType } from "../platform/space-type";
import { appSpace } from "./app";
import { feedingSpace } from "./feeding";
import { machineSpace } from "./machine";

/** Read at startup: vars are there before the first request. */
const env = workerEnv as unknown as Partial<Env>;

const ALL_TYPES: readonly SpaceType[] = [feedingSpace, machineSpace, appSpace];

/** A comma-separated list of type ids from a var; unset means `fallback`. */
function idsFrom(value: string | undefined, fallback: readonly string[]): Set<string> {
  const ids = (value ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  return new Set(ids.length ? ids : fallback);
}

/**
 * The space types this deployment serves (`SPACE_TYPES`, every type when unset, as in local dev
 * and tests). Each site runs the same code with its own list: agentspace.* serves app,
 * feed.* serves feeding, machine.* serves machine, each with its own database.
 */
const enabled = idsFrom(env.SPACE_TYPES, ALL_TYPES.map((t) => t.id));
export const spaceTypes: ReadonlyMap<string, SpaceType> = new Map(ALL_TYPES.filter((t) => enabled.has(t.id)).map((t) => [t.id, t]));

/**
 * The types the root MCP endpoint (/mcp) serves: what it lists, creates and runs (`ROOT_SPACE_TYPES`,
 * app when unset). Spaces of the other types are reached only through their own URL
 * (/mcp/spaces/<id>), which serves every type this deployment has.
 */
export const ROOT_SPACE_TYPES: ReadonlySet<string> = new Set([...idsFrom(env.ROOT_SPACE_TYPES, ["app"])].filter((id) => spaceTypes.has(id)));
