import type { Localized } from "../../../i18n";
import type { SourceId } from "./sources";

/**
 * To-dos by age, from the "每天 / 每周 / 每月待办" table of the reviewed guide.
 * Daily items reset every local day, weekly ones every ISO week; "once" items
 * belong to an age stage (a check-up, a self-check, a first time) and stay
 * done once ticked.
 */
export type AgendaCadence = "daily" | "weekly" | "once";

export type AgendaTemplate = {
  /** Stable key; "once" keys are unique across all bands. */
  key: string;
  cadence: AgendaCadence;
  text: Localized<string>;
  sources: SourceId[];
  /** Show only from this age (months) within the band, e.g. the 18-month check-up in the 13–18 band. */
  fromMonth?: number;
  /** Ticked automatically by entries in the log. */
  doneBy?: "weight_this_week" | "solid_today";
};

export type AgendaBand = { from: number; to: number | null; items: AgendaTemplate[] };

const daily = (key: string, zh: string, en: string, ...sources: SourceId[]): AgendaTemplate => ({ key, cadence: "daily", text: { "zh-CN": zh, en }, sources });
const weekly = (key: string, zh: string, en: string, ...sources: SourceId[]): AgendaTemplate => ({ key, cadence: "weekly", text: { "zh-CN": zh, en }, sources });
const once = (key: string, zh: string, en: string, ...sources: SourceId[]): AgendaTemplate => ({ key, cadence: "once", text: { "zh-CN": zh, en }, sources });
const from = (month: number, t: AgendaTemplate): AgendaTemplate => ({ ...t, fromMonth: month });

const SKIN = daily("skin_to_skin", "肌肤接触", "Skin-to-skin time", "nhc", "aap");
const VITAMIN_D = daily("vitamin_d", "维生素 D 400 IU", "Vitamin D 400 IU", "nhc", "aap");
const WEIGH_IN: AgendaTemplate = { ...weekly("weigh_in", "称一次体重", "Weigh the baby", "common"), doneBy: "weight_this_week" };

export const AGENDA_BANDS: AgendaBand[] = [
  {
    from: 0,
    to: 1,
    items: [
      SKIN,
      daily("tummy_time", "趴趴 2–3 次，每次 3–5 分钟", "Tummy time 2–3 times, 3–5 minutes each", "aap"),
      daily("tracking_cards", "看黑白卡 / 追视卡几分钟", "A few minutes of black-and-white or tracking cards", "common"),
      daily("talk_face", "面对面说话、唱歌", "Talk and sing face to face", "common"),
      VITAMIN_D,
      { ...WEIGH_IN, text: { "zh-CN": "称一次体重，确认回到出生体重", en: "Weigh the baby; check they are back to birth weight" } },
      weekly("sleep_check", "检查睡眠环境：仰卧、床上没有杂物", "Check the sleep space: on the back, nothing in the crib", "aap"),
      once("checkup_nhc_1m", "满月体检", "One-month check-up", "nhc"),
      once("checkup_aap_1m", "出生 3–5 天及 1 个月内的体检", "Check-ups at 3–5 days and by 1 month", "aap"),
    ],
  },
  {
    from: 1,
    to: 3,
    items: [
      SKIN,
      daily("tummy_time", "趴趴：满 7 周时每天累计 15–30 分钟", "Tummy time: 15–30 minutes a day by 7 weeks", "aap"),
      daily("tracking_cards", "追视卡或红球追视 2–3 次", "Tracking cards or a red ball, 2–3 times", "common"),
      daily("talk_turns", "回应宝宝的声音，轮流「对话」", "Answer their sounds and take turns", "common"),
      VITAMIN_D,
      weekly("color_cards", "从黑白卡换到彩色卡", "Move from black-and-white to colour cards", "common"),
      WEIGH_IN,
      once("checkup_aap_2m", "2 月龄体检", "2-month check-up", "aap"),
      from(2, once("selfcheck_cdc_2m", "满 2 个月对照里程碑自查", "2-month milestone self-check", "cdc")),
      once("first_smile", "记录第一次社交性微笑", "Record the first social smile", "cdc"),
    ],
  },
  {
    from: 3,
    to: 4,
    items: [
      daily("tummy_time", "趴趴，练习前臂撑", "Tummy time, pushing up on forearms", "aap"),
      daily("grasp", "抓握摇铃", "Grasp a rattle", "common"),
      daily("find_sound", "听声寻源", "Find the sound", "common"),
      VITAMIN_D,
      weekly("mirror", "照镜子游戏", "Mirror play", "common"),
      once("checkup_nhc_3m", "3 月龄体检和预警征象筛查", "3-month check-up and warning-sign screening", "nhc"),
    ],
  },
  {
    from: 4,
    to: 6,
    items: [
      daily("reach", "够取玩具", "Reach for toys", "common"),
      daily("roll_practice", "侧身 / 翻身练习", "Side-lying and rolling practice", "common"),
      daily("cloth_books", "一起看布书", "Look at cloth books together", "common"),
      VITAMIN_D,
      weekly("small_items", "收好小物件和纽扣电池", "Put away small objects and button batteries", "common"),
      once("checkup_aap_4m", "4 月龄体检", "4-month check-up", "aap"),
      once("selfcheck_cdc_4m", "4 个月里程碑自查", "4-month milestone self-check", "cdc"),
      once("iron_ask", "母乳喂养的宝宝：问医生是否需要补铁", "Breastfed: ask the doctor about iron", "aap"),
      once("first_roll", "记录第一次翻身", "Record the first roll", "cdc"),
    ],
  },
  {
    from: 6,
    to: 7,
    items: [
      { ...daily("solids", "辅食 1–2 次", "Solids 1–2 times", "nhc"), doneBy: "solid_today" },
      daily("supported_sit", "扶坐、双手传递玩具", "Supported sitting; pass toys hand to hand", "common"),
      daily("read_books", "读绘本", "Read picture books", "common"),
      VITAMIN_D,
      weekly("new_food", "每 2–3 天加一种新食物并观察", "Add one new food every 2–3 days and watch", "common"),
      once("checkup_6m", "6 月龄体检", "6-month check-up", "nhc", "aap"),
      once("selfcheck_cdc_6m", "6 个月里程碑自查", "6-month milestone self-check", "cdc"),
    ],
  },
  {
    from: 7,
    to: 9,
    items: [
      daily("crawling", "爬行练习", "Crawling practice", "common"),
      daily("finger_food", "手指食物", "Finger foods", "common"),
      daily("hide_find", "藏玩具找东西", "Hide-and-find a toy", "common"),
      VITAMIN_D,
      weekly("home_safety", "居家安全检查：插座、楼梯、桌角", "Baby-proofing check: outlets, stairs, corners", "common"),
      from(8, once("checkup_nhc_8m", "8 月龄体检和预警征象筛查", "8-month check-up and warning-sign screening", "nhc")),
    ],
  },
  {
    from: 9,
    to: 12,
    items: [
      { ...daily("solids_more", "辅食 2–3 次", "Solids 2–3 times", "nhc"), doneBy: "solid_today" },
      daily("point_name", "指物命名", "Name what they point at", "common"),
      daily("imitate", "拍手、挥手模仿", "Clapping and waving games", "common"),
      daily("pull_stand", "扶站 / 扶走", "Pull to stand and cruise", "common"),
      VITAMIN_D,
      weekly("simple_asks", "简单指令游戏", "Simple-request games", "common"),
      once("checkup_aap_9m", "9 月龄体检和发育筛查", "9-month check-up and developmental screening", "aap"),
      once("selfcheck_cdc_9m", "9 个月里程碑自查", "9-month milestone self-check", "cdc"),
    ],
  },
  {
    from: 12,
    to: 13,
    items: [
      daily("cup", "用杯子喝水", "Drink from a cup", "common"),
      daily("read_together", "亲子共读", "Read together", "common"),
      daily("walk_outside", "户外走路", "Walk outdoors", "common"),
      weekly("body_parts", "指认身体部位", "Point to body parts", "common"),
      once("checkup_12m", "12 月龄体检", "12-month check-up", "nhc", "aap"),
      once("selfcheck_cdc_12m", "1 岁里程碑自查", "1-year milestone self-check", "cdc"),
    ],
  },
  {
    from: 13,
    to: 19,
    items: [
      daily("no_screens", "不看屏幕", "No screens", "nhc"),
      daily("expand_words", "把单词扩成短句", "Turn single words into short sentences", "common"),
      daily("spoon", "自己用勺", "Use a spoon", "common"),
      daily("outside_play", "户外跑、爬", "Run and climb outdoors", "common"),
      weekly("pretend", "涂鸦、假装游戏、简单家务", "Scribbling, pretend play, simple chores", "common"),
      from(15, once("checkup_aap_15m", "15 月龄体检", "15-month check-up", "aap")),
      from(15, once("selfcheck_cdc_15m", "15 个月里程碑自查", "15-month milestone self-check", "cdc")),
      from(15, once("first_steps", "记录第一次独立走路", "Record the first steps", "cdc")),
      from(18, once("checkup_18m", "18 月龄体检，含发育和自闭症筛查", "18-month check-up with developmental and autism screening", "nhc", "aap")),
      from(18, once("selfcheck_cdc_18m", "18 个月里程碑自查", "18-month milestone self-check", "cdc")),
    ],
  },
  {
    from: 19,
    to: null,
    items: [
      daily("screens", "2 岁前不看屏幕；满 2 岁后每天 ≤ 1 小时、每次 ≤ 20 分钟", "No screens before 2; after 2, at most 1 hour a day, 20 minutes at a time", "nhc"),
      daily("open_questions", "多问开放式问题", "Ask open questions", "common"),
      daily("self_care", "自己穿脱、洗手", "Dress and wash hands themselves", "common"),
      weekly("peers", "和同龄小朋友一起玩", "Play with other children", "common"),
      from(24, once("checkup_24m", "24 月龄体检，含自闭症筛查", "24-month check-up with autism screening", "nhc", "aap")),
      from(24, once("selfcheck_cdc_24m", "2 岁里程碑自查", "2-year milestone self-check", "cdc")),
      once("potty_signs", "观察如厕准备信号", "Watch for potty-readiness signs", "common"),
    ],
  },
];

export function agendaBandFor(months: number): AgendaBand {
  return AGENDA_BANDS.find((b) => months >= b.from && (b.to === null || months < b.to)) ?? AGENDA_BANDS.at(-1)!;
}

/** Templates due at this age (respecting fromMonth). */
export function templatesFor(months: number): AgendaTemplate[] {
  return agendaBandFor(months).items.filter((t) => t.fromMonth === undefined || months >= t.fromMonth);
}

/** ISO week label, e.g. "2026-W48", of a calendar date. */
export function isoWeek(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const year = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export function periodOf(cadence: AgendaCadence, date: string): string {
  return cadence === "daily" ? date : cadence === "weekly" ? isoWeek(date) : "once";
}
