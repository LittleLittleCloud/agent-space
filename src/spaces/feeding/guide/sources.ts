import type { Localized } from "../../../i18n";

/**
 * Where each piece of the growth guide comes from. Every catalog item, to-do
 * and reminder names at least one source; spaces choose which sources to show.
 * "common" marks common parenting practice with no guideline behind it.
 */
export const SOURCE_IDS = ["nhc", "cdc", "aap", "who", "common"] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

export type Source = {
  /** Short tag shown after an item, e.g. 〔卫健委〕. */
  label: Localized<string>;
  name: Localized<string>;
  url: string | null;
};

export const SOURCES: Record<SourceId, Source> = {
  nhc: {
    label: { "zh-CN": "卫健委", en: "NHC China" },
    name: { "zh-CN": "国家卫生健康委员会", en: "National Health Commission of China" },
    url: "https://wsjsw.linyi.gov.cn/info/1042/21449.htm",
  },
  cdc: {
    label: { "zh-CN": "CDC", en: "CDC" },
    name: { "zh-CN": "美国疾控中心「Learn the Signs. Act Early.」", en: "CDC Learn the Signs. Act Early." },
    url: "https://www.cdc.gov/act-early/milestones/key-points.html",
  },
  aap: {
    label: { "zh-CN": "AAP", en: "AAP" },
    name: { "zh-CN": "美国儿科学会", en: "American Academy of Pediatrics" },
    url: "https://www.aap.org/en/patient-care/developmental-surveillance-and-screening-patient-care/",
  },
  who: {
    label: { "zh-CN": "WHO", en: "WHO" },
    name: { "zh-CN": "世界卫生组织", en: "World Health Organization" },
    url: "https://www.who.int/tools/child-growth-standards/standards/motor-development-milestones",
  },
  common: {
    label: { "zh-CN": "常见做法", en: "Common practice" },
    name: { "zh-CN": "常见育儿做法（没有指南出处）", en: "Common parenting practice (no guideline source)" },
    url: null,
  },
};

/** Keeps an item when at least one of its sources is enabled. */
export function visible<T extends { sources: readonly SourceId[] }>(items: readonly T[], enabled: readonly SourceId[]): T[] {
  return items.filter((item) => item.sources.some((s) => enabled.includes(s)));
}
