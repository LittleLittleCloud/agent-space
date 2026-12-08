import type { SpaceType } from "../platform/space-type";
import { feedingSpace } from "./feeding";
import { machineSpace } from "./machine";

/** Every space type the platform serves. Adding a type means adding it here; the platform layer does not change. */
export const spaceTypes: ReadonlyMap<string, SpaceType> = new Map([
  [feedingSpace.id, feedingSpace],
  [machineSpace.id, machineSpace],
]);
