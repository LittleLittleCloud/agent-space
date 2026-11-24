import * as z from "zod/v4";

import { LOCALES, type Locale } from "../../../i18n";
import { SpaceError } from "../../../platform/errors";
import type { ReadTool, ToolContext, WriteTool } from "../../../platform/space-type";
import { feedingSettings, type FeedingSettings } from "../settings";
import { babyAge } from "./age";
import { AGE_BANDS, GUIDE_DRAFT, bandFor, type GuideItem } from "./catalog";
import { SOURCE_IDS, SOURCES, visible, type SourceId } from "./sources";

export const GUIDE_DISCLAIMER =
  "General guidance only, not a diagnosis. Every child develops at their own pace. The content is a draft pending pediatrician review. Never judge whether development is normal; relay the items with their sources and suggest asking the doctor.";

export function guideSettingsOf(ctx: ToolContext): FeedingSettings {
  return feedingSettings.parse(ctx.space.settings);
}

const presentItem = (item: GuideItem, lang: Locale, enabled: readonly SourceId[]) => ({
  id: item.id,
  text: item.text[lang],
  sources: item.sources.filter((s) => enabled.includes(s)),
});

/** Source id → name, tag and link, for the sources that are enabled. */
export function presentSources(enabled: readonly SourceId[], lang: Locale) {
  return Object.fromEntries(enabled.map((id) => [id, { label: SOURCES[id].label[lang], name: SOURCES[id].name[lang], url: SOURCES[id].url }]));
}

const getMilestones: ReadTool<{
  month: z.ZodOptional<z.ZodNumber>;
  lang: z.ZodDefault<z.ZodEnum<{ en: "en"; "zh-CN": "zh-CN" }>>;
}> = {
  kind: "read",
  name: "get_milestones",
  title: "Growth guide for the baby's age",
  description:
    "Milestones, suggested activities, notes and see-a-doctor warning signs for the baby's current age (or a given month), each with its sources. Uses corrected age for babies born 3+ weeks early when a due date is set. Never judge whether the baby's development is normal: relay the items and their sources and suggest the family ask their doctor.",
  minRole: "viewer",
  input: {
    month: z.number().int().min(0).max(36).optional().describe("Age in completed months. Defaults to the baby's current age."),
    lang: z.enum(LOCALES).default("en").describe("Language of the item texts. Agents can leave the default and translate."),
  },
  async run(ctx, input) {
    const settings = guideSettingsOf(ctx);
    const allSources = SOURCE_IDS.map((id) => ({ id, label: SOURCES[id].label[input.lang], name: SOURCES[id].name[input.lang], enabled: settings.guideSources.includes(id) }));
    if (!settings.guideEnabled) return { enabled: false, message: "The growth guide is turned off for this space (set_guide_settings).", allSources };
    const age = babyAge(settings, ctx.now, ctx.space.timezone);
    const months = input.month ?? age?.months;
    if (months === undefined) {
      throw new SpaceError("invalid_input", "No birth date yet: set it with set_birth_info, or pass month.");
    }
    const band = bandFor(months);
    const enabled = settings.guideSources;
    const list = (items: GuideItem[]) => visible(items, enabled).map((i) => presentItem(i, input.lang, enabled));
    return {
      enabled: true,
      draft: GUIDE_DRAFT,
      age: age && { months: age.months, days: age.days, corrected: age.corrected, countedFrom: age.from },
      band: { id: band.id, title: band.title[input.lang], fromMonth: band.from, toMonth: band.to },
      next: AGE_BANDS.find((b) => b.from > band.from)?.from ?? null,
      milestones: list(band.milestones),
      activities: list(band.activities),
      notes: list(band.notes),
      warnings: list(band.warnings),
      sources: presentSources(enabled, input.lang),
      allSources,
      disclaimer: GUIDE_DISCLAIMER,
    };
  },
};

const guideText = {
  "zh-CN": (who: string) => `${who} 更新了成长指南设置`,
  en: (who: string) => `${who} updated the growth guide settings`,
};

const setGuideSettings: WriteTool<{
  guideEnabled: z.ZodOptional<z.ZodBoolean>;
  guideSources: z.ZodOptional<z.ZodArray<z.ZodEnum<{ [K in SourceId]: K }>>>;
}> = {
  kind: "write",
  name: "set_guide_settings",
  title: "Configure the growth guide",
  description:
    "Turn the growth guide (milestones, to-dos, reminders) on or off, and choose which sources it shows: nhc (China National Health Commission), cdc, aap, who, common (common practice with no guideline). An item shows when at least one of its sources is on. Admins and the owner only.",
  minRole: "admin",
  input: {
    guideEnabled: z.boolean().optional(),
    guideSources: z.array(z.enum(SOURCE_IDS)).min(1).optional().describe("At least one source"),
  },
  async plan(ctx, input) {
    const before = guideSettingsOf(ctx);
    const after: FeedingSettings = { ...before };
    if (input.guideEnabled !== undefined) after.guideEnabled = input.guideEnabled;
    if (input.guideSources !== undefined) after.guideSources = SOURCE_IDS.filter((s) => input.guideSources!.includes(s));
    const stored = feedingSettings.parse(after);
    const shown = { guideEnabled: stored.guideEnabled, guideSources: stored.guideSources };
    return {
      statements: [ctx.env.DB.prepare("UPDATE space SET settings = ? WHERE id = ?").bind(JSON.stringify(stored), ctx.space.id)],
      result: shown,
      activity: {
        entityType: "feeding_settings",
        entityId: ctx.space.id,
        action: "update",
        summary: guideText[ctx.space.locale](ctx.actor.displayName),
        data: { before: { guideEnabled: before.guideEnabled, guideSources: before.guideSources }, after: shown },
      },
    };
  },
};

export const guideTools = [getMilestones, setGuideSettings];
