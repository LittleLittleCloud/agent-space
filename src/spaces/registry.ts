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
