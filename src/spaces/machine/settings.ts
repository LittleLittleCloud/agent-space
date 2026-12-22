import * as z from "zod/v4";

import { MACHINE_BACKENDS, type MachineSettings } from "./protocol";

/**
 * A machine's settings, as the connector reports them in hello. They are chosen only at the computer
 * (msc set mode container|host, msc set network|gpu, msc set shell); the space shows them and never changes them.
 */
export const machineSettingsSchema = z.object({ network: z.boolean(), gpu: z.boolean(), backend: z.enum(MACHINE_BACKENDS), desktop: z.boolean(), browser: z.boolean(), shell: z.boolean() }).partial();

/** Applies a partial patch (unknown keys and wrong types ignored) on top of complete settings. */
export function mergeSettings(current: MachineSettings, patch: unknown): MachineSettings {
  const parsed = machineSettingsSchema.safeParse(patch);
  const p = parsed.success ? parsed.data : {};
  const shell = p.shell ?? current.shell;
  return { network: p.network ?? current.network, gpu: p.gpu ?? current.gpu, backend: p.backend ?? current.backend, desktop: p.desktop ?? current.desktop, browser: p.browser ?? current.browser, ...(shell === undefined ? {} : { shell }) };
}
