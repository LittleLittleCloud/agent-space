import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { createDb } from "../src/db/client";
import { space } from "../src/db/schema";
import { formatSpaceTime } from "../src/lib/time";
import { toRecord } from "../src/platform/spaces";
import { addDays } from "../src/spaces/feeding/guide/age";
import { isoWeek as isoWeekOf } from "../src/spaces/feeding/guide/agenda";
import { feedingReminders } from "../src/spaces/feeding/guide/reminders";
import { addMember, apiCall, appEnv, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}
async function readContext(spaceId: string) {
  const db = createDb(appEnv);
  const row = (await db.select().from(space).where(eq(space.id, spaceId)).get())!;
  return { env: appEnv, db, space: toRecord(row), now: new Date() };
}
type Item = { key: string; cadence: string; period: string; done: boolean; sources: string[]; custom?: { id: string; overdue: boolean; addedBy: string; date: string; time: string | null } };
const today = () => formatSpaceTime(new Date(), "Asia/Shanghai").slice(0, 10);
const agendaOn = async (user: TestUser, spaceId: string, date: string) => (await tool(user, spaceId, "get_agenda", { date })).body.result.items as Item[];
const customOn = async (user: TestUser, spaceId: string, date: string) => (await agendaOn(user, spaceId, date)).filter((i) => i.custom);

describe("family to-dos", () => {
  it("shows a one-off to-do from 3 days before, keeps it as overdue until checked, and works without a birth date", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const date = addDays(today(), 7);
    const added = await tool(mom, spaceId, "add_agenda_item", { text: "看儿医", date, time: "10:30" });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const id = added.body.result.item.id;
    expect(added.body.result.item).toMatchObject({ text: "看儿医", date, time: "10:30", repeat: "none", addedBy: "妈妈", key: `custom:${id}` });

    expect(await customOn(mom, spaceId, addDays(date, -4))).toEqual([]);
    const before = await customOn(mom, spaceId, addDays(date, -3));
    expect(before).toEqual([expect.objectContaining({ key: `custom:${id}`, cadence: "once", period: "once", sources: [], done: false })]);
    expect(before[0]!.custom).toMatchObject({ overdue: false, addedBy: "妈妈", time: "10:30" });
    expect((await customOn(mom, spaceId, addDays(date, 2)))[0]!.custom!.overdue).toBe(true);

    // Checking off works with the same tool (dated on the item's day); once the day has passed it drops off.
    expect((await tool(mom, spaceId, "check_agenda_item", { key: `custom:${id}`, date })).status).toBe(200);
    expect((await customOn(mom, spaceId, date))[0]!.done).toBe(true);
    expect(await customOn(mom, spaceId, addDays(date, 1))).toEqual([]);

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    const [, m, d] = date.split("-").map(Number);
    expect(activity.body.items.map((i) => i.summary)).toContain(`妈妈 添加了待办：${m}月${d}日 10:30 看儿医`);
  });

  it("repeats daily or weekly within until, and shows with the guide off", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: addDays(today(), -40) });
    await tool(mom, spaceId, "set_guide_settings", { guideEnabled: false });
    const start = addDays(today(), 1);
    await tool(mom, spaceId, "add_agenda_item", { text: "补维生素 AD", date: start, repeat: "daily", until: addDays(start, 2) });
    await tool(mom, spaceId, "add_agenda_item", { text: "剪指甲", date: start, repeat: "weekly" });
    expect((await tool(mom, spaceId, "add_agenda_item", { text: "x", date: start, until: start })).status).toBe(400);
    expect((await tool(mom, spaceId, "add_agenda_item", { text: "x", date: start, repeat: "daily", until: today() })).status).toBe(400);

    expect(await agendaOn(mom, spaceId, today())).toEqual([]);
    const day2 = await agendaOn(mom, spaceId, addDays(start, 1));
    expect(day2.map((i) => [i.cadence, i.period])).toEqual([
      ["daily", addDays(start, 1)],
      ["weekly", isoWeekOf(addDays(start, 1))],
    ]);
    expect((await agendaOn(mom, spaceId, addDays(start, 3))).map((i) => i.cadence)).toEqual(["weekly"]);
  });

  it("lets the author or an admin change and delete it, not other members or viewers", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const grandpa = await addMember(mom, spaceId, "viewer", "爷爷");
    expect((await tool(grandpa, spaceId, "add_agenda_item", { text: "x", date: today() })).status).toBe(403);
    const id = (await tool(dad, spaceId, "add_agenda_item", { text: "打疫苗", date: addDays(today(), 2) })).body.result.item.id;

    const other = await addMember(mom, spaceId, "member", "奶奶");
    expect((await tool(other, spaceId, "update_agenda_item", { id, date: addDays(today(), 3) })).status).toBe(403);
    const moved = await tool(dad, spaceId, "update_agenda_item", { id, date: addDays(today(), 3), time: "09:00" });
    expect(moved.body.result.item).toMatchObject({ date: addDays(today(), 3), time: "09:00" });
    expect((await tool(mom, spaceId, "update_agenda_item", { id, time: null })).body.result.item.time).toBeNull();

    expect((await tool(other, spaceId, "delete_agenda_item", { id })).status).toBe(403);
    expect((await tool(mom, spaceId, "delete_agenda_item", { id })).status).toBe(200);
    expect(await customOn(mom, spaceId, addDays(today(), 3))).toEqual([]);
    expect((await tool(mom, spaceId, "delete_agenda_item", { id })).status).toBe(404);
  });

  it("reminds the evening before and an hour before, unless done or deleted, even without a birth date", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const date = "2027-01-06";
    const withTime = (await tool(mom, spaceId, "add_agenda_item", { text: "看儿医", date, time: "10:30" })).body.result.item.id;
    const noTime = (await tool(mom, spaceId, "add_agenda_item", { text: "买尿布", date })).body.result.item.id;
    // Asia/Shanghai is UTC+8: 20:00 the day before = 12:00Z; 09:30 = 01:30Z; 09:00 = 01:00Z.
    const around = (iso: string) => ({ from: new Date(Date.parse(iso) - 5 * 60_000), to: new Date(Date.parse(iso) + 5 * 60_000) });
    const ctx = await readContext(spaceId);

    const eve = await feedingReminders(ctx, around("2027-01-05T12:00:00Z"));
    expect(eve.map((r) => [r.key, r.title, r.body])).toEqual([
      [`custom:${withTime}:${date}:eve`, "明天 10:30：看儿医", "妈妈 添加的待办"],
      [`custom:${noTime}:${date}:eve`, "明天：买尿布", "妈妈 添加的待办"],
    ]);
    expect((await feedingReminders(ctx, around("2027-01-06T01:30:00Z"))).map((r) => r.key)).toEqual([`custom:${withTime}:${date}:day`]);
    expect((await feedingReminders(ctx, around("2027-01-06T01:00:00Z"))).map((r) => [r.key, r.title])).toEqual([[`custom:${noTime}:${date}:day`, "今天：买尿布"]]);

    await tool(mom, spaceId, "check_agenda_item", { key: `custom:${noTime}`, date });
    await tool(mom, spaceId, "delete_agenda_item", { id: withTime });
    expect(await feedingReminders(ctx, around("2027-01-05T12:00:00Z"))).toEqual([]);
  });
});
