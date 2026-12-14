import type { Env } from "../../env";
import type { AppSpaceDO } from "./do";

/** The DO's methods as the caller sees them. Cloudflare's own RPC types turn results that hold `unknown` into never. */
type AppStub = {
  [K in "info" | "readFile" | "readDraft" | "saveDraft" | "publishDraft" | "publish" | "callAction" | "runScheduled" | "readState" | "disconnect" | "purge"]: (...args: Parameters<AppSpaceDO[K]>) => Promise<Awaited<ReturnType<AppSpaceDO[K]>>>;
} & { fetch(request: Request): Promise<Response> };

export const appStub = (env: Env, spaceId: string) => env.APP_SPACE.get(env.APP_SPACE.idFromName(spaceId)) as unknown as AppStub;
