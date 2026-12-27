import type { Locale } from "../i18n";
import { spaceTypes } from "../spaces/registry";

/**
 * Which site this deployment is, from the types it serves (SPACE_TYPES): feed.* serves only baby logs,
 * machine.* only shared computers, anything else is Agent Space (also local dev and tests, which serve
 * every type). The feed site keeps Agent Space's shell under its own name; the machine site has its own
 * shell and look (src/sites/machine, public/machine).
 */
export type SiteId = "agentspace" | "feed" | "machine";

const only = (id: string) => spaceTypes.size === 1 && spaceTypes.has(id);
export const SITE: SiteId = only("machine") ? "machine" : only("feeding") ? "feed" : "agentspace";

export type SiteInfo = {
  brand: Record<Locale, string>;
  /** Letter or glyph in the brand mark. */
  mark: string;
  manifest: string;
  icon: string;
  /** 1200×630 picture for link previews (scripts/og-images.mjs). */
  ogImage: Record<Locale, string>;
  /** Loaded after /styles.css. */
  stylesheet?: string;
  /** Browser chrome colour per colour scheme; without it the Agent Space pair is used. */
  themeColor?: { light: string; dark: string };
};

const SITES: Record<SiteId, SiteInfo> = {
  agentspace: { brand: { en: "Agent Space", "zh-CN": "Agent Space" }, mark: "A", manifest: "/manifest.webmanifest", icon: "/icon.svg", ogImage: { en: "/og-en.png", "zh-CN": "/og-zh.png" } },
  feed: { brand: { en: "Baby Log", "zh-CN": "宝宝日志" }, mark: "B", manifest: "/feed/manifest.webmanifest", icon: "/feed/icon.svg", ogImage: { en: "/feed/og-en.png", "zh-CN": "/feed/og-zh.png" } },
  machine: {
    brand: { en: "Machine Space", "zh-CN": "Machine Space" },
    mark: ">_",
    manifest: "/machine/manifest.webmanifest",
    icon: "/machine/icon.svg",
    ogImage: { en: "/machine/og-en.png", "zh-CN": "/machine/og-zh.png" },
    stylesheet: "/machine/machine.css",
    themeColor: { light: "#f6f7f5", dark: "#0a0e0b" },
  },
};

export const site: SiteInfo = SITES[SITE];
export const brandOf = (locale: Locale) => site.brand[locale];
