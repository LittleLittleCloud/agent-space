import type { SpaceType } from "../platform/space-type";
import { appSpace } from "./app";
import { feedingSpace } from "./feeding";
import { ledgerSpace } from "./ledger";
import { machineSpace } from "./machine";

/** Every space type the platform serves. Adding a type means adding it here; the platform layer does not change. */
export const spaceTypes: ReadonlyMap<string, SpaceType> = new Map([
  [feedingSpace.id, feedingSpace],
  [ledgerSpace.id, ledgerSpace],
  [machineSpace.id, machineSpace],
  [appSpace.id, appSpace],
]);

/**
 * The types the root MCP endpoint (/mcp) serves: what it lists, creates and runs.
 * Spaces of the other types are reached only through their own URL (/mcp/spaces/<id>),
 * which serves every type.
 */
export const ROOT_SPACE_TYPES: ReadonlySet<string> = new Set([appSpace.id]);
