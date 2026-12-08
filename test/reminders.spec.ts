import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { createDb } from "../src/db/client";
import { space } from "../src/db/schema";
import { base64UrlEncode } from "../src/lib/crypto";
import { toRecord } from "../src/platform/spaces";
import { dispatchReminder, sweepReminders } from "../src/push/reminders";
import type { PushTarget, VapidKeys } from "../src/push/webpush";
import { feedingReminders } from "../src/spaces/feeding/guide/reminders";
import { addMember, apiCall, appEnv, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

async function generateVapid(): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return {
    publicKey: base64UrlEncode(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer)),
    privateKey: jwk.d!,
    subject: "mailto:test@example.com",
  };
}

async function readContext(spaceId: string, now: Date) {
  const db = createDb(appEnv);
  const row = (await db.select().from(space).where(eq(space.id, spaceId)).get())!;
  return { env: appEnv, db, space: toRecord(row), now };
}

// 09:00 in Asia/Shanghai is 01:00 UTC.
const window = (day: string) => ({ from: new Date(`${day}T00:55:00Z`), to: new Date(`${day}T01:05:00Z`) });

describe("feeding reminders", () => {
  it("sends a month reminder on the anniversary and the morning to-dos on other days, tagged with sources", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-09-24" });

    const onAnniversary = await feedingReminders(await readContext(spaceId, new Date("2026-11-24T01:05:00Z")), window("2026-11-24"));
    expect(onAnniversary).toHaveLength(1);
    expect(onAnniversary[0]).toMatchObject({
      key: "month:2",
      kind: "month",
      dueAt: new Date("2026-11-24T01:00:00Z"),
      title: "小满满 2 个月了",
      url: `/spaces/${spaceId}/growth`,
    });
    expect(onAnniversary[0]!.body).toBe("本月重点：肌肤接触〔卫健委、AAP〕 · 趴趴：满 7 周时每天累计 15–30 分钟〔AAP〕 · 追视卡或红球追视 2–3 次〔常见做法〕");

    const nextDay = await feedingReminders(await readContext(spaceId, new Date("2026-11-25T01:05:00Z")), window("2026-11-25"));
    expect(nextDay.map((r) => r.key)).toEqual(["daily:2026-11-25"]);
    expect(nextDay[0]!.title).toBe("小满的今日待办");
    expect(nextDay[0]!.body).toContain("维生素 D 400 IU〔卫健委、AAP〕");

    // Outside 09:00, nothing; with the guide off, nothing.
    expect(await feedingReminders(await readContext(spaceId, new Date()), { from: new Date("2026-11-25T02:00:00Z"), to: new Date("2026-11-25T02:10:00Z") })).toEqual([]);
    await tool(mom, spaceId, "set_guide_settings", { guideEnabled: false });
    expect(await feedingReminders(await readContext(spaceId, new Date()), window("2026-11-25"))).toEqual([]);
  });

  it("follows the source setting and English spaces", async () => {
    const mom = await signUp("Mom");
    const created = await apiCall<{ id: string }>(mom, "POST", "/spaces", {
      type: "feeding",
      name: "Max",
      displayName: "Mom",
      timezone: "Asia/Shanghai",
      locale: "en",
      settings: { babyName: "Max" },
    });
    const spaceId = created.body.id;
    await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-10-24" });
    await tool(mom, spaceId, "set_guide_settings", { guideSources: ["aap"] });
    const [r] = await feedingReminders(await readContext(spaceId, new Date()), window("2026-11-24"));
    expect(r).toMatchObject({ key: "month:1", title: "Max is 1 month old" });
    expect(r!.body).toBe("This month: Skin-to-skin time [AAP] · Tummy time: 15–30 minutes a day by 7 weeks [AAP] · Vitamin D 400 IU [AAP]");
  });
});

describe("reminder pipeline", () => {
  it("stores each reminder once, however often the window is swept", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-09-24" });
    const now = new Date("2026-11-24T01:05:00Z");
    // Only this space is due for a sweep.
    await appEnv.DB.prepare("UPDATE space SET reminders_swept_at = ?").bind(now.getTime()).run();
    const rewind = () => appEnv.DB.prepare("UPDATE space SET reminders_swept_at = ? WHERE id = ?").bind(Date.parse("2026-11-24T00:55:00Z"), spaceId).run();

    await rewind();
    expect((await sweepReminders(appEnv, now)).created).toBe(1);
    const row = await appEnv.DB.prepare("SELECT kind, title, due_at, reminders_swept_at FROM reminder JOIN space ON space.id = reminder.space_id WHERE space_id = ?")
      .bind(spaceId)
      .first<{ kind: string; title: string; due_at: number; reminders_swept_at: number }>();
    expect(row).toMatchObject({ kind: "month", title: "小满满 2 个月了", due_at: Date.parse("2026-11-24T01:00:00Z"), reminders_swept_at: now.getTime() });

    await rewind();
    expect((await sweepReminders(appEnv, now)).created).toBe(0);
  });

  it("pushes to every member who wants it and is idempotent", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const grandma = await addMember(mom, spaceId, "viewer", "奶奶");
    for (const u of [mom, dad, grandma]) {
      await apiCall(u, "POST", "/push/subscriptions", { endpoint: `https://push.example.net/${u.id}`, keys: { p256dh: "B".padEnd(87, "A"), auth: "A".repeat(22) } });
    }
    expect((await apiCall(dad, "PUT", `/spaces/${spaceId}/notifications`, { enabled: true, quietStart: null, quietEnd: null, reminderKinds: { daily: false } })).status).toBe(200);
    await apiCall(grandma, "PUT", `/spaces/${spaceId}/notifications`, { enabled: false, quietStart: null, quietEnd: null });

    const now = Date.now();
    const insert = (key: string, kind: string, dueAt: number) =>
      appEnv.DB.prepare("INSERT INTO reminder (space_id, key, kind, due_at, title, body, url, created_at) VALUES (?, ?, ?, ?, '小满的今日待办', '趴趴〔AAP〕', '/g', ?)")
        .bind(spaceId, key, kind, dueAt, now)
        .run();
    await insert("daily:x", "daily", now - 60_000);
    await insert("month:x", "month", now - 60_000);
    await insert("daily:old", "daily", now - 25 * 3600_000);

    const keys = await generateVapid();
    const env = { ...appEnv, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey };
    const sent: { target: PushTarget; payload: any }[] = [];
    const sender = async (target: PushTarget, payload: unknown) => (sent.push({ target, payload }), "sent" as const);

    // The person who set things up is notified too; dad turned daily off; grandma muted the space.
    expect(await dispatchReminder(env, { spaceId, key: "daily:x" }, sender)).toEqual({ sent: 1 });
    expect(sent[0]).toMatchObject({ target: { endpoint: `https://push.example.net/${mom.id}` }, payload: { title: "小满的今日待办", body: "趴趴〔AAP〕", url: "/g", tag: `space-${spaceId}-reminder-daily` } });
    expect(await dispatchReminder(env, { spaceId, key: "month:x" }, sender)).toEqual({ sent: 2 });
    expect(await dispatchReminder(env, { spaceId, key: "daily:x" }, sender)).toEqual({ sent: 0 });
    expect(await dispatchReminder(env, { spaceId, key: "daily:old" }, sender)).toEqual({ sent: 0 });
    const pending = await appEnv.DB.prepare("SELECT COUNT(*) AS n FROM reminder WHERE space_id = ? AND sent_at IS NULL").bind(spaceId).first<{ n: number }>();
    expect(pending!.n).toBe(0);
  });

  it("exposes reminder kinds and keeps a member's switches", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await apiCall(mom, "PUT", `/spaces/${spaceId}/notifications`, { enabled: true, quietStart: null, quietEnd: null, reminderKinds: { daily: false } });
    // Saving without reminderKinds keeps them.
    await apiCall(mom, "PUT", `/spaces/${spaceId}/notifications`, { enabled: true, quietStart: 1320, quietEnd: 420 });
    const detail = await apiCall<any>(mom, "GET", `/spaces/${spaceId}`);
    expect(detail.body.notifications).toMatchObject({ quietStart: 1320, reminderKinds: { daily: false } });
    expect(detail.body.type.reminderKinds.map((k: { id: string }) => k.id)).toEqual(expect.arrayContaining(["month", "daily"]));
  });
});

// Local times in Asia/Shanghai (UTC+8): 12:00 = 04:00Z, 16:00 = 08:00Z.
const at = (day: string, utcHour: number) => ({
  from: new Date(Date.parse(`${day}T00:00:00Z`) + utcHour * 3600_000 - 5 * 60_000),
  to: new Date(Date.parse(`${day}T00:00:00Z`) + utcHour * 3600_000 + 5 * 60_000),
});
const byKind = <T extends { kind: string }>(list: T[], kind: string) => list.filter((r) => r.kind === kind);

describe("more feeding reminder rules", () => {
  it("nudges in the afternoon about what is still open", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-09-24" });
    await tool(mom, spaceId, "check_agenda_item", { key: "tummy_time", date: "2026-11-25" });
    const [nudge] = await feedingReminders(await readContext(spaceId, new Date()), at("2026-11-25", 8));
    expect(nudge).toMatchObject({ key: "nudge:2026-11-25", kind: "nudge", title: "小满今天还有 4 项待办" });
    expect(nudge!.body).not.toContain("趴趴");
  });

  it("reminds about check-ups a week ahead, per enabled schedule", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-09-24" });
    const ctx = async () => readContext(spaceId, new Date());
    expect(byKind(await feedingReminders(await ctx(), at("2026-12-17", 4)), "checkup")).toEqual([
      expect.objectContaining({ key: "checkup:3m", title: "小满的 3 月龄体检快到了", body: "2026-12-24 满 3 个月，记得预约儿保体检〔卫健委〕" }),
    ]);
    expect(byKind(await feedingReminders(await ctx(), at("2027-03-17", 4)), "checkup")[0]!.body).toBe("2027-03-24 满 6 个月，记得预约儿保体检〔卫健委、AAP〕");
    await tool(mom, spaceId, "set_guide_settings", { guideSources: ["aap"] });
    expect(byKind(await feedingReminders(await ctx(), at("2026-12-17", 4)), "checkup")).toEqual([]);
    expect(byKind(await feedingReminders(await ctx(), at("2027-01-17", 4)), "checkup")[0]).toMatchObject({ key: "checkup:4m" });
  });

  it("asks for milestone self-checks, weigh-ins and safety at the right ages", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-09-24" });
    const ctx = async () => readContext(spaceId, new Date());

    const dec1 = await feedingReminders(await ctx(), at("2026-12-01", 4));
    expect(byKind(dec1, "selfcheck")).toEqual([expect.objectContaining({ key: "selfcheck:2m", body: "对照本月里程碑看看做到了哪些，没做到的下次体检时问问医生〔CDC〕" })]);
    expect(byKind(dec1, "weight")).toEqual([expect.objectContaining({ key: "weight:2026-W49", body: "已经 68 天没有记录体重了〔常见做法〕" })]);

    await tool(mom, spaceId, "log_weight", { weight: 5.2, unit: "kg" });
    expect(byKind(await feedingReminders(await ctx(), at("2026-12-01", 4)), "weight")).toEqual([]);

    expect(byKind(await feedingReminders(await ctx(), at("2027-01-25", 4)), "safety")).toEqual([expect.objectContaining({ key: "safety:roll", title: "宝宝快会翻身了" })]);
    expect(byKind(await feedingReminders(await ctx(), at("2027-04-25", 4)), "safety")).toEqual([expect.objectContaining({ key: "safety:crawl" })]);
  });

  it("pushes the NHC warning signs a week after 3, 6, 8, 12, 18 and 24 months, apart from the self-check", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-09-24" });
    const ctx = async () => readContext(spaceId, new Date());

    expect(byKind(await feedingReminders(await ctx(), at("2026-12-31", 4)), "warning")).toEqual([
      expect.objectContaining({
        key: "warning:3m",
        title: "小满 3 个月：出现以下情况请咨询医生",
        body: "对很大的声音没有反应；逗引时不发音或不会微笑；不注视人脸，不追视移动的人或物品；俯卧时不会抬头〔卫健委〕",
        url: `/spaces/${spaceId}/growth#warnings`,
      }),
    ]);
    // 8 months uses the 7–8 month band's signs.
    expect(byKind(await feedingReminders(await ctx(), at("2027-05-31", 4)), "warning")[0]!.body).toMatch(/^听到声音无应答；/);
    // On 6, 12, 18 and 24 months it arrives as a separate push next to the self-check.
    const sixMonths = await feedingReminders(await ctx(), at("2027-03-31", 4));
    expect(sixMonths.map((r) => r.key)).toEqual(expect.arrayContaining(["selfcheck:6m", "warning:6m"]));
    // No warning at ages without NHC signs, and none with the NHC source off.
    expect(byKind(await feedingReminders(await ctx(), at("2027-01-31", 4)), "warning")).toEqual([]);
    await tool(mom, spaceId, "set_guide_settings", { guideSources: ["cdc", "aap", "who", "common"] });
    expect(byKind(await feedingReminders(await ctx(), at("2026-12-31", 4)), "warning")).toEqual([]);
  });

  it("suggests starting solids at 6 months until a solid feed is logged", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-05-10" });
    const ctx = async () => readContext(spaceId, new Date());
    expect(byKind(await feedingReminders(await ctx(), at("2026-11-24", 4)), "solids")).toEqual([
      expect.objectContaining({ key: "solids:6m", title: "小满满 6 个月了", body: "可以开始添加辅食，从富含铁的食物开始〔卫健委〕" }),
    ]);
    await tool(mom, spaceId, "log_feed", { method: "solid" });
    expect(byKind(await feedingReminders(await ctx(), at("2026-11-24", 4)), "solids")).toEqual([]);
  });

  it("lists every reminder kind for the switches", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const detail = await apiCall<any>(mom, "GET", `/spaces/${spaceId}`);
    expect(detail.body.type.reminderKinds.map((k: { id: string }) => k.id)).toEqual(["month", "daily", "nudge", "checkup", "selfcheck", "warning", "weight", "solids", "safety", "custom"]);
  });
});
