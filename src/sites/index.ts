import { env as workerEnv } from "cloudflare:workers";

import type { Env } from "../env";
import type { Locale } from "../i18n";
import { spaceTypes } from "../spaces/registry";

/**
 * Which site this deployment is, from the types it serves (SPACE_TYPES): feed.* serves only baby logs,
 * machine.* only shared computers, anything else is App Space (also local dev and tests, which serve
 * every type). The feed site keeps App Space's shell under its own name; the machine site has its own
 * shell and look (src/sites/machine, public/machine).
 */
export type SiteId = "app" | "feed" | "machine";

const only = (id: string) => spaceTypes.size === 1 && spaceTypes.has(id);
export const SITE: SiteId = only("machine") ? "machine" : only("feeding") ? "feed" : "app";

export type SiteInfo = {
  brand: Record<Locale, string>;
  /** Letter or glyph in the brand mark. */
  mark: string;
  /** Where it is served, without a trailing slash. */
  origin: string;
  /** Absent on the project's page, which is not an app to install. */
  manifest?: string;
  icon: string;
  /** 1200×630 picture for link previews (scripts/og-images.mjs). */
  ogImage: Record<Locale, string>;
  /** Loaded after /styles.css. */
  stylesheet?: string;
  /** Browser chrome colour per colour scheme; without it the App Space pair is used. */
  themeColor?: { light: string; dark: string };
};

const env = workerEnv as unknown as Env;
const origin = env.APP_URL.replace(/\/$/, "");

const SITES: Record<SiteId, SiteInfo> = {
  app: { brand: { en: "App Space", "zh-CN": "App Space" }, mark: "A", origin, manifest: "/manifest.webmanifest", icon: "/icon.svg", ogImage: { en: "/og-en.png", "zh-CN": "/og-zh.png" } },
  feed: { brand: { en: "Baby Log", "zh-CN": "宝宝日志" }, mark: "B", origin, manifest: "/feed/manifest.webmanifest", icon: "/feed/icon.svg", ogImage: { en: "/feed/og-en.png", "zh-CN": "/feed/og-zh.png" } },
  machine: {
    brand: { en: "Machine Space", "zh-CN": "Machine Space" },
    mark: ">_",
    origin,
    manifest: "/machine/manifest.webmanifest",
    icon: "/machine/icon.svg",
    ogImage: { en: "/machine/og-en.png", "zh-CN": "/machine/og-zh.png" },
    stylesheet: "/machine/machine.css",
    themeColor: { light: "#f6f7f5", dark: "#0a0e0b" },
  },
};

export const site: SiteInfo = SITES[SITE];
export const brandOf = (locale: Locale, of = site) => of.brand[locale];

/**
 * Agent Space, the open-source project the products are built on. App Space's Worker serves its
 * introduction page on PROJECT_URL, the address App Space used to have (src/index.tsx).
 */
export const projectSite: SiteInfo = {
  brand: { en: "Agent Space", "zh-CN": "Agent Space" },
  mark: "A",
  origin: (env.PROJECT_URL ?? "https://agentspace.littlelittlecloud.com").replace(/\/$/, ""),
  icon: "/icon.svg",
  ogImage: { en: "/project/og-en.png", "zh-CN": "/project/og-zh.png" },
};
