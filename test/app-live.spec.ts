import { describe, expect, it, vi } from "vitest";

import { purgeSpace } from "../src/platform/purge";
import { addMember, apiCall, appEnv, BASE, createFeedingSpace, request, signUp, type TestUser } from "./helpers";

const CODE = `
export const add = { description: "Count up", async run(_, ctx) { await ctx.state.set("n", ((await ctx.state.get("n")) ?? 0) + 1); } };
export const same = { description: "Changes nothing", async run(_, ctx) { await ctx.state.set("n", await ctx.state.get("n")); } };
export const fail = { description: "Saves nothing", async run(_, ctx) { await ctx.state.set("n", 99); throw new Error("no"); } };
`;

const tool = (user: TestUser, spaceId: string, name: string, input: unknown) => apiCall<any>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
const act = (user: TestUser, spaceId: string, action: string) => tool(user, spaceId, "call_action", { action });

async function appSpace() {
  const owner = await signUp("Owner");
  const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { type: "app", name: "Chess", displayName: "Owner", timezone: "Asia/Shanghai", locale: "en" });
  const spaceId = created.body.id;
  expect((await tool(owner, spaceId, "write_app_file", { path: "actions.js", content: CODE })).status).toBe(200);
  return { owner, spaceId };
}

const upgrade = (user: TestUser | null, spaceId: string, headers: Record<string, string> = {}) =>
  request(`/api/spaces/${spaceId}/app/live`, { headers: { upgrade: "websocket", origin: BASE, ...(user ? { cookie: user.cookie } : {}), ...headers } });

async function watch(user: TestUser, spaceId: string) {
  const response = await upgrade(user, spaceId);
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  const messages: string[] = [];
  const closed: number[] = [];
  ws.addEventListener("message", (event) => void messages.push(event.data as string));
  ws.addEventListener("close", (event) => void closed.push(event.code));
  ws.accept();
  return { ws, messages, closed };
}

const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5000, interval: 20 });
const seqs = (...list: number[]) => list.map((stateSeq) => JSON.stringify({ stateSeq }));

describe("live changes of an app space", () => {
  it("tells every open page when the state changed, and only then", async () => {
    const { owner, spaceId } = await appSpace();
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const [a, b] = [await watch(owner, spaceId), await watch(viewer, spaceId)];
    await eventually(() => expect([a.messages, b.messages]).toEqual([seqs(0), seqs(0)]));

    expect((await act(owner, spaceId, "add")).status).toBe(200);
    expect((await act(owner, spaceId, "same")).status).toBe(200);
    expect((await act(owner, spaceId, "fail")).status).toBe(400);
    expect((await act(owner, spaceId, "add")).status).toBe(200);
    await eventually(() => expect([a.messages, b.messages]).toEqual([seqs(0, 1, 2), seqs(0, 1, 2)]));

    // A page that connects late starts from the current number.
    const late = await watch(viewer, spaceId);
    await eventually(() => expect(late.messages).toEqual(seqs(2)));
  });

  it("answers pings and accepts nothing else", async () => {
    const { owner, spaceId } = await appSpace();
    const page = await watch(owner, spaceId);
    page.ws.send("ping");
    await eventually(() => expect(page.messages).toContain("pong"));
    page.ws.send("hello");
    await eventually(() => expect(page.closed).toEqual([1008]));
  });

  it("is only for signed-in members, from this site, on app spaces", async () => {
    const { owner, spaceId } = await appSpace();
    const stranger = await signUp("Stranger");
    expect((await upgrade(null, spaceId)).status).toBe(401);
    expect((await upgrade(stranger, spaceId)).status).toBe(404);
    expect((await upgrade(owner, spaceId, { origin: "https://evil.example" })).status).toBe(403);
    expect((await apiCall(owner, "GET", `/spaces/${spaceId}/app/live`)).status).toBe(426);
    expect((await upgrade(owner, await createFeedingSpace(owner))).status).toBe(404);
  });

  it("limits the open pages of one member, not of the others", async () => {
    const { owner, spaceId } = await appSpace();
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    for (let i = 0; i < 20; i++) await watch(viewer, spaceId);
    expect((await upgrade(viewer, spaceId)).status).toBe(429);
    expect((await upgrade(owner, spaceId)).status).toBe(101);
  });

  it("cuts off a removed member, and everyone once the space is deleted", async () => {
    const { owner, spaceId } = await appSpace();
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const [a, b] = [await watch(owner, spaceId), await watch(viewer, spaceId)];
    expect((await apiCall(owner, "DELETE", `/spaces/${spaceId}/members/${viewer.id}`)).status).toBe(200);
    await eventually(() => expect(b.closed).toEqual([4003]));
    expect(a.closed).toEqual([]);

    await purgeSpace(appEnv, spaceId);
    await eventually(() => expect(a.closed).toEqual([4003]));
  });
});
