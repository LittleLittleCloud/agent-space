import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STYLE_GUIDE, STYLE_TAG } from "../src/spaces/app/page-style";
import { grantCredit } from "../src/platform/billing";
import { purgeSpace, sweepPurges } from "../src/platform/purge";
import { addMember, apiCall, appEnv, callTool, connectAgent, createFeedingSpace, listTools, request, signUp, type TestUser } from "./helpers";

const CODE = `
export const vote = {
  description: "Vote for an option",
  input: { type: "object", properties: { option: { type: "string", minLength: 1 } }, required: ["option"], additionalProperties: false },
  async run({ option }, ctx) {
    const votes = (await ctx.state.get("votes")) ?? {};
    votes[option] = (votes[option] ?? 0) + 1;
    await ctx.state.set("votes", votes);
    return votes;
  },
};
export const reset = { description: "Start over", minRole: "admin", async run(_, ctx) { await ctx.state.delete("votes"); } };
export const me = { description: "Who is calling", minRole: "viewer", run: (_, ctx) => ctx.viewer };
`;

/** Wraps a run body in an action named `go`. */
const go = (body: string, extra = "") => `export const go = { description: "Test", ${extra} async run(args, ctx) { ${body} } };`;

async function createAppSpace(owner: TestUser, name = "Lunch") {
  const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { type: "app", name, displayName: "Owner", timezone: "Asia/Shanghai", locale: "en" });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}

const run = (user: TestUser, spaceId: string, name: string, input: unknown = {}, clientRequestId?: string) =>
  apiCall<any>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input, clientRequestId });
const publish = (user: TestUser, spaceId: string, content: string, expectedVersion?: number) =>
  run(user, spaceId, "write_app_file", { path: "actions.js", content, ...(expectedVersion === undefined ? {} : { expectedVersion }) });
const call = (user: TestUser, spaceId: string, action: string, args?: unknown) => run(user, spaceId, "call_action", { action, ...(args ? { args } : {}) });
const state = async (user: TestUser, spaceId: string, input: unknown = {}) => (await run(user, spaceId, "get_state", input)).body.result;

async function appWith(code: string) {
  const owner = await signUp("Owner");
  const spaceId = await createAppSpace(owner);
  const published = await publish(owner, spaceId, code);
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return { owner, spaceId };
}

const stubOf = (spaceId: string) => appEnv.APP_SPACE.get(appEnv.APP_SPACE.idFromName(spaceId));

describe("app space", () => {
  it("publishes code and runs its actions from the web and from agents alike", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const token = await connectAgent(owner, spaceId);
    const path = `/mcp/spaces/${spaceId}`;
    const tools = await listTools(token, path);
    // An agent that has not read the guide learns from the tool itself that there is one.
    expect(tools.find((t) => t.name === "write_app_file")).toMatchObject({ description: expect.stringMatching(/get_space.*file uploads.*schedule/) });
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["list_actions", "call_action", "get_state", "read_app_file", "write_app_file"]));

    expect((await call(owner, spaceId, "vote", { option: "noodles" })).body).toMatchObject({ result: { action: "vote", result: { noodles: 1 }, stateSeq: 1 } });
    const viaAgent = await callTool(token, path, "call_action", { action: "vote", args: { option: "noodles" } });
    expect(viaAgent).toMatchObject({ isError: false, value: { result: { noodles: 2 }, stateSeq: 2 } });
    expect(await state(owner, spaceId)).toEqual({ stateSeq: 2, values: { votes: { noodles: 2 } } });

    const { body } = await apiCall<{ items: { summary: string }[] }>(owner, "GET", `/spaces/${spaceId}/activity`);
    const lines = body.items.map((a) => a.summary);
    expect(lines).toContain("Owner published actions.js (app version 1)");
    expect(lines.filter((l) => l === "Owner ran vote")).toHaveLength(2);
  });

  it("checks each action's own role, and only the owner touches the code", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const member = await addMember(owner, spaceId, "member", "Sam");
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const names = async (user: TestUser) => (await run(user, spaceId, "list_actions")).body.result.actions.map((a: { name: string }) => a.name);

    expect(await names(viewer)).toEqual(["me"]);
    expect((await names(member)).sort()).toEqual(["me", "vote"]);
    expect((await call(viewer, spaceId, "me")).body.result.result).toEqual({ userId: viewer.id, name: "Vic", role: "viewer" });
    expect((await call(viewer, spaceId, "vote", { option: "a" })).status).toBe(403);
    expect((await call(member, spaceId, "reset")).status).toBe(403);
    expect((await call(owner, spaceId, "reset")).status).toBe(200);

    const admin = await addMember(owner, spaceId, "admin", "Ada");
    expect((await publish(admin, spaceId, CODE)).status).toBe(403);
    expect((await run(admin, spaceId, "read_app_file", { path: "actions.js" })).status).toBe(403);
    expect((await run(owner, spaceId, "read_app_file", { path: "actions.js" })).body.result).toEqual({ path: "actions.js", version: 1, content: CODE, connections: [] });
  });

  it("refuses bad arguments and unknown actions without running anything", async () => {
    const { owner, spaceId } = await appWith(CODE);
    for (const args of [{}, { option: 3 }, { option: "" }, { option: "a", extra: 1 }]) {
      expect((await call(owner, spaceId, "vote", args)).status, JSON.stringify(args)).toBe(400);
    }
    expect((await call(owner, spaceId, "nope")).status).toBe(404);
    expect((await call(owner, spaceId, "toString")).status).toBe(404);
    expect(await state(owner, spaceId)).toEqual({ stateSeq: 0, values: {} });
  });

  it("keeps all of an action's writes or none", async () => {
    const { owner, spaceId } = await appWith(
      `${go('await ctx.state.set("a", 1); await ctx.state.set("b", 2); if (args.fail) throw new Error("changed my mind"); return ctx.state.get("a");')}
       export const same = { description: "Writes what is already there", run: (_, ctx) => ctx.state.set("a", 1) };`,
    );
    const failed = await call(owner, spaceId, "go", { fail: true });
    expect(failed.status).toBe(400);
    expect(failed.body.error.message).toBe("changed my mind");
    expect(await state(owner, spaceId)).toEqual({ stateSeq: 0, values: {} });

    expect((await call(owner, spaceId, "go")).body.result).toMatchObject({ result: 1, stateSeq: 1 });
    // Nothing really changed: no new stateSeq and no activity line.
    const same = await call(owner, spaceId, "same");
    expect(same.body.result.stateSeq).toBe(1);
    expect(same.body.seq).toBeUndefined();
  });

  it("runs actions one at a time, so concurrent calls lose nothing", async () => {
    const { owner, spaceId } = await appWith(go('const n = (await ctx.state.get("n")) ?? 0; await new Promise((r) => setTimeout(r, 5)); await ctx.state.set("n", n + 1); return n + 1;'));
    const results = await Promise.all(Array.from({ length: 12 }, () => call(owner, spaceId, "go")));
    expect(results.map((r) => r.body.result.result).sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect((await state(owner, spaceId)).values).toEqual({ n: 12 });
  });

  it("lists state by prefix with the call's own writes on top", async () => {
    const { owner, spaceId } = await appWith(`
      export const seed = { description: "Seed", async run(_, ctx) { for (const k of ["todo:1", "todo:2", "todo:3", "x_y", "xzy"]) await ctx.state.set(k, k); } };
      ${go('await ctx.state.delete("todo:1"); await ctx.state.set("todo:0", "new"); const page = await ctx.state.list("todo:", { limit: 2 }); await ctx.state.set("todo:2", "two"); return [page, await ctx.state.get("todo:1") === undefined];')}`);
    await call(owner, spaceId, "seed");
    expect((await call(owner, spaceId, "go")).body.result.result).toEqual([[{ key: "todo:0", value: "new" }, { key: "todo:2", value: "todo:2" }], true]);
    expect((await state(owner, spaceId, { prefix: "todo:" })).values).toEqual({ "todo:0": "new", "todo:2": "two", "todo:3": "todo:3" });
    expect((await state(owner, spaceId, { prefix: "x_" })).values).toEqual({ x_y: "x_y" });
    expect((await state(owner, spaceId, { keys: ["xzy", "missing"] })).values).toEqual({ xzy: "xzy" });
  });

  it("enforces the size limits", async () => {
    const { owner, spaceId } = await appWith(`
      export const big = { description: "One value over 64 KB", run: (_, ctx) => ctx.state.set("k", "x".repeat(65 * 1024)) };
      export const fill = { description: "About 6 MB", input: { type: "object", properties: { p: { type: "string" } } }, async run({ p }, ctx) { const v = "x".repeat(60 * 1024); for (let i = 0; i < 102; i++) await ctx.state.set(p + i, v); } };
      export const clear = { description: "Delete", async run(_, ctx) { for (let i = 0; i < 102; i++) await ctx.state.delete("a" + i); } };
      export const long = { description: "A result over 256 KB", run: () => "x".repeat(300 * 1024) };`);
    expect((await call(owner, spaceId, "big")).status).toBe(400);
    expect((await call(owner, spaceId, "long")).status).toBe(400);
    expect((await call(owner, spaceId, "fill", { p: "a" })).status).toBe(200);
    expect((await call(owner, spaceId, "fill", { p: "b" })).body.error.code).toBe("quota_exceeded");
    expect((await state(owner, spaceId, { prefix: "b" })).values).toEqual({});
    expect((await call(owner, spaceId, "clear")).status).toBe(200);
    expect((await call(owner, spaceId, "fill", { p: "b" })).status).toBe(200);
  });

  it("refuses code that does not load and keeps the live version", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const bad: [string, RegExp][] = [
      ["export const a = {", /./],
      ["throw new Error('at load')", /at load/],
      ["const a = 1;", /exports no actions/],
      ["export const helper = () => 1;", /no run function/],
      ["export default { description: 'x', run() {} };", /not a usable action name/],
      ["export const a = { run() {} };", /description/],
      ["export const a = { description: 'x', minRole: 'god', run() {} };", /minRole/],
      ["export const a = { description: 'x', input: { type: 'string' }, run() {} };", /type "object"/],
      ["export const a = { description: 'x', input: { type: 'object', properties: { s: { type: 'string', pattern: '(a+)+$' } } }, run() {} };", /pattern/],
      ["import _ from 'lodash'; export const a = { description: 'x', run() {} };", /./],
    ];
    for (const [code, message] of bad) {
      const refused = await publish(owner, spaceId, code);
      expect(refused.status, code).toBe(400);
      expect(refused.body.error.message, code).toMatch(message);
    }
    // A field may be called like a refused keyword.
    const fine = await publish(owner, spaceId, "export const a = { description: 'x', input: { type: 'object', properties: { pattern: { type: 'string' } } }, run() {} };");
    expect(fine.body.result).toMatchObject({ version: 2 });
    expect((await publish(owner, spaceId, CODE, 1)).status).toBe(409);
    expect((await publish(owner, spaceId, CODE, 2)).body.result).toMatchObject({ version: 3 });
  });

  it("gives the code no network, no bindings and no way into another space", async () => {
    const probe = `let calls = 0;
      export const net = { description: "Fetch", run: () => fetch("https://example.com").then(() => "reached") };
      export const socket = { description: "Raw TCP", async run() { const { connect } = await import("cloudflare:sockets"); const s = connect("example.com:80"); await s.opened; return "reached"; } };
      export const env = { description: "Env", async run() { const w = await import("cloudflare:workers"); return Object.keys(w.env ?? {}); } };
      export const count = { description: "A module global", run: () => ++calls };`;
    const a = await appWith(probe);
    const b = await appWith(probe);
    expect((await call(a.owner, a.spaceId, "net")).status).toBe(400);
    expect((await call(a.owner, a.spaceId, "socket")).status).toBe(400);
    expect((await call(a.owner, a.spaceId, "env")).body.result.result).toEqual([]);
    // Same code, but each space has its own isolate.
    await call(a.owner, a.spaceId, "count");
    await call(a.owner, a.spaceId, "count");
    expect((await call(b.owner, b.spaceId, "count")).body.result.result).toBe(1);
  });

  describe("ctx.fetch", () => {
    afterEach(() => vi.restoreAllMocks());

    /** The outside world: a path → response table. Records what was asked of it. */
    function internet(replies: Record<string, () => Response>) {
      const asked: { url: string; headers: Headers; method: string | undefined; body: unknown }[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        asked.push({ url: String(url), headers: new Headers(init?.headers), method: init?.method, body: init?.body });
        const reply = replies[String(url)];
        if (!reply) throw new Error("unexpected request");
        return reply();
      });
      return asked;
    }
    const net = (body: string, hosts = ["api.quotes.com", "cdn.quotes.com"]) => go(body, `hosts: ${JSON.stringify(hosts)},`);
    const GET = 'input: { type: "object", properties: { url: { type: "string" } } }, hosts: ["api.quotes.com", "cdn.quotes.com"],';

    it("reaches the hosts an action declares and nothing else", async () => {
      const { owner, spaceId } = await appWith(go("const r = await ctx.fetch(args.url, { headers: { authorization: 'k', 'cf-worker': 'x' } }); return { status: r.status, type: r.headers.get('content-type'), body: await r.text() };", GET));
      const redirect = (to: string) => () => new Response(null, { status: 302, headers: { location: to } });
      const asked = internet({
        "https://api.quotes.com/a": () => Response.json({ price: 1 }),
        "https://api.quotes.com/moved": redirect("https://cdn.quotes.com/b"),
        "https://cdn.quotes.com/b": () => new Response("moved"),
        "https://api.quotes.com/away": redirect("https://evil.com/"),
        "https://api.quotes.com/down": redirect("http://api.quotes.com/a"),
        "https://api.quotes.com/loop": redirect("/loop"),
      });
      const get = async (url: string) => (await call(owner, spaceId, "go", { url })).body;

      expect((await get("https://api.quotes.com/a")).result.result).toEqual({ status: 200, type: "application/json", body: '{"price":1}' });
      expect(asked[0]!.headers.get("authorization")).toBe("k");
      expect(asked[0]!.headers.has("cf-worker")).toBe(false);
      expect((await get("https://api.quotes.com/moved")).result.result.body).toBe("moved");
      expect(asked[2]!.headers.has("authorization")).toBe(false);

      const before = asked.length;
      for (const url of ["https://evil.com/", "https://api.quotes.com.evil.com/", "http://api.quotes.com/a", "https://api.quotes.com:8443/a", "https://u:p@api.quotes.com/a", "https://127.0.0.1/", "/a"]) {
        expect((await get(url)).error.message, url).toMatch(/^ctx\.fetch: /);
      }
      expect(asked.length).toBe(before);
      expect((await get("https://api.quotes.com/away")).error.message).toMatch(/evil\.com is not in this action's hosts/);
      expect((await get("https://api.quotes.com/down")).error.message).toMatch(/only plain https/);
      expect((await get("https://api.quotes.com/loop")).error.message).toMatch(/too many redirects/);

      expect((await run(owner, spaceId, "list_actions")).body.result.actions[0].hosts).toEqual(["api.quotes.com", "cdn.quotes.com"]);
      const usage = await appEnv.DB.prepare("SELECT fetches FROM code_usage WHERE space_id = ?").bind(spaceId).first<{ fetches: number }>();
      expect(usage!.fetches).toBe(asked.length);
    });

    it("refuses without hosts, and caps requests, sizes and methods", async () => {
      const asked = internet({ "https://api.quotes.com/a": () => new Response("ok"), "https://api.quotes.com/big": () => new Response("x".repeat(2 * 1024 * 1024 + 1)) });
      const attempt = async (code: string) => {
        const { owner, spaceId } = await appWith(code);
        return (await call(owner, spaceId, "go")).body;
      };
      const one = 'return (await ctx.fetch("https://api.quotes.com/a")).text();';
      expect((await attempt(go(one))).error.message).toMatch(/not in this action's hosts/);
      expect((await attempt(net('return (await ctx.fetch("https://api.quotes.com/big")).text();'))).error.message).toMatch(/larger than 2 MB/);
      expect((await attempt(net('await ctx.fetch("https://api.quotes.com/a", { method: "TRACE" });'))).error.message).toMatch(/only GET, HEAD, POST, PUT, PATCH, DELETE/);
      expect((await attempt(net('await ctx.fetch("https://api.quotes.com/a", { method: "GET", body: "hi" });'))).error.message).toMatch(/GET request has no body/);
      for (const method of ["PUT", "PATCH", "DELETE"]) {
        expect((await attempt(net(`await ctx.fetch("https://api.quotes.com/a", { method: "${method.toLowerCase()}", body: "hi" });`))).result).toBeDefined();
        expect(asked.at(-1)).toMatchObject({ method, body: "hi" });
      }
      expect((await attempt(net('await ctx.fetch("https://api.quotes.com/a", { method: "POST", body: "hi" });'))).result).toBeDefined();
      expect(asked.at(-1)).toMatchObject({ method: "POST", body: "hi" });
      const before = asked.length;
      expect((await attempt(net('await Promise.all(Array.from({ length: 80 }, () => ctx.fetch("https://api.quotes.com/a")));'))).error.message).toMatch(/at most 60 requests/);
      expect(asked.length - before).toBe(60);

      const { owner, spaceId } = await appWith(net(one));
      await runInDurableObject(stubOf(spaceId), (_, ctx) => {
        ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (name, value) VALUES ('fetches', 10000)");
      });
      expect((await call(owner, spaceId, "go")).body.error.message).toMatch(/requests for today/);
    });

    it("refuses hosts that are not public names", async () => {
      const owner = await signUp("Owner");
      const spaceId = await createAppSpace(owner);
      for (const host of ["localhost", "10.0.0.1", "[::1]", "*.quotes.com", "https://quotes.com", "quotes.com:8443", "db.internal", "Quotes.com", new URL(appEnv.APP_URL).hostname]) {
        expect((await publish(owner, spaceId, net("", [host]))).status, host).toBe(400);
      }
    });
  });

  it("gives up on an action that never finishes, and the next one runs", { timeout: 30_000 }, async () => {
    const { owner, spaceId } = await appWith(`
      let saved;
      ${go('saved = ctx.state; await ctx.state.set("stuck", 1); await new Promise((r) => setTimeout(r, 60_000));')}
      export const after = { description: "Uses the old call's state", run: () => saved ? saved.set("late", 1) : null };`);
    const stuck = await call(owner, spaceId, "go");
    expect(stuck.body.error.message).toMatch(/did not finish/);
    await call(owner, spaceId, "after");
    expect((await state(owner, spaceId)).values).toEqual({});
  });

  it("hands the owner's page to members as data, with its restrictions first", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const member = await addMember(owner, spaceId, "member", "</script>");
    const url = `/api/spaces/${spaceId}/app/page`;
    const open = (user: TestUser) => request(url, { headers: { cookie: user.cookie } });
    expect((await open(owner)).status).toBe(404);
    expect((await run(owner, spaceId, "list_actions")).body.result).toMatchObject({ version: 1, pageVersion: 0 });

    const html = "<!doctype html><title>Lunch</title><h1>Vote</h1>";
    const published = await run(owner, spaceId, "write_app_file", { path: "index.html", content: html, expectedVersion: 1 });
    expect(published.body.result).toMatchObject({ path: "index.html", version: 2 });
    expect((await run(owner, spaceId, "list_actions")).body.result).toMatchObject({ version: 2, pageVersion: 2, actions: [{ name: "me" }, { name: "reset" }, { name: "vote" }] });
    expect((await run(owner, spaceId, "read_app_file", { path: "index.html" })).body.result).toEqual({ path: "index.html", version: 2, content: html });
    expect((await run(member, spaceId, "write_app_file", { path: "index.html", content: html })).status).toBe(403);

    const page = await open(member);
    expect(page.status).toBe(200);
    // Not a document of this site, however it is opened.
    expect(page.headers.get("content-type")).toContain("application/json");
    const { html: text } = await page.json<{ html: string }>();
    expect(text).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; /);
    expect(text.endsWith(html)).toBe(true);
    // The viewer's name is data in a script: it must not be able to close it.
    expect(text).toContain("\\u003c/script>");
    expect(text.match(/<\/script>/g)).toHaveLength(1);

    expect((await open(await signUp("Stranger"))).status).toBe(404);
    expect((await request(url)).status).toBe(401);
    const space = await request(`/spaces/${spaceId}`, { headers: { cookie: owner.cookie } });
    expect(space.headers.get("content-security-policy")).toBe("frame-src 'none'");

    expect((await run(owner, spaceId, "write_app_file", { path: "index.html", content: "é".repeat(300 * 1024) })).status).toBe(413);
  });

  it("saves a page that polls, and warns the agent to use app.onChange", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const write = (content: string, extra = {}) => run(owner, spaceId, "write_app_file", { path: "index.html", content, ...extra });
    const polling = `<script>function refresh() { app.call("me").then(render); } setInterval(refresh, 5000);</script>`;

    const live = await write(polling);
    expect(live.status).toBe(200);
    expect(live.body.result).toMatchObject({ version: 2, warnings: [expect.stringContaining("app.onChange")] });
    expect((await run(owner, spaceId, "read_app_file", { path: "index.html" })).body.result.content).toBe(polling);
    expect((await write(polling, { draft: true })).body.result.warnings).toHaveLength(1);

    const fixed = `<script>function refresh() { app.call("me").then(render); } refresh(); app.onChange(refresh);</script>`;
    expect((await write(fixed)).body.result).not.toHaveProperty("warnings");
    expect((await run(owner, spaceId, "write_app_file", { path: "actions.js", content: CODE })).body.result).not.toHaveProperty("warnings");
  });

  it("keeps a draft of the page for the owner until it is published", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const member = await addMember(owner, spaceId, "admin", "Member");
    const write = (content: string, extra = {}) => run(owner, spaceId, "write_app_file", { path: "index.html", content, ...extra });
    const open = async (user: TestUser, query = "") => {
      const res = await request(`/api/spaces/${spaceId}/app/page${query}`, { headers: { cookie: user.cookie } });
      return { status: res.status, body: await res.json<{ html: string; draft: number }>() };
    };
    expect((await write("<h1>Live</h1>")).body.result).toMatchObject({ version: 2 });

    const saved = await write("<h1>One</h1>", { draft: true, expectedVersion: 2 });
    expect(saved.body.result).toEqual({ path: "index.html", version: 2, draft: 1, previewUrl: `${appEnv.APP_URL}/spaces/${spaceId}?draft` });
    expect((await write("<h1>Old</h1>", { draft: true, expectedVersion: 1 })).status).toBe(409);
    expect((await run(owner, spaceId, "write_app_file", { path: "actions.js", content: CODE, draft: true })).status).toBe(400);

    // Nobody but the owner sees it or hears of it.
    expect((await open(member)).body.html).toContain("<h1>Live</h1>");
    expect((await open(member, "?draft")).status).toBe(403);
    expect((await run(member, spaceId, "publish_draft", { draft: 1 })).status).toBe(403);
    expect((await run(member, spaceId, "list_actions")).body.result).toMatchObject({ pageVersion: 2, draft: 0 });
    expect((await run(owner, spaceId, "list_actions")).body.result).toMatchObject({ pageVersion: 2, draft: 1 });
    expect((await open(owner, "?draft")).body).toMatchObject({ draft: 1, html: expect.stringContaining("<h1>One</h1>") });
    expect((await run(owner, spaceId, "read_app_file", { path: "index.html", draft: true })).body.result).toEqual({ path: "index.html", version: 2, draft: 1, content: "<h1>One</h1>" });

    // Signing in first leads back to it.
    expect((await request(`/spaces/${spaceId}?draft`, { redirect: "manual" })).headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/spaces/${spaceId}?draft`)}`);

    // Only the draft that was looked at can go live.
    await write("<h1>Two</h1>", { draft: true });
    expect((await run(owner, spaceId, "publish_draft", { draft: 1 })).status).toBe(409);
    expect((await run(owner, spaceId, "publish_draft", { draft: 2 })).body.result).toMatchObject({ path: "index.html", version: 3 });
    expect((await open(member)).body.html).toContain("<h1>Two</h1>");
    expect((await open(owner, "?draft")).status).toBe(404);
    expect((await run(owner, spaceId, "publish_draft", { draft: 2 })).status).toBe(404);

    // Publishing a page directly leaves no older draft to publish over it.
    await write("<h1>Three</h1>", { draft: true });
    await write("<h1>Four</h1>");
    expect((await run(owner, spaceId, "list_actions")).body.result).toMatchObject({ version: 4, pageVersion: 4, draft: 0 });
  });

  it("gives the site's look to a page that asks for it, and leaves others alone", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const pageOf = async (content: string) => {
      expect((await run(owner, spaceId, "write_app_file", { path: "index.html", content })).status).toBe(200);
      const res = await request(`/api/spaces/${spaceId}/app/page`, { headers: { cookie: owner.cookie } });
      return (await res.json<{ html: string }>()).html;
    };
    expect(await pageOf("<!doctype html><h1>Plain</h1>")).not.toContain("<style>");

    const html = `<!doctype html>${STYLE_TAG}<style>h1 { color: red }</style><h1>Styled</h1>`;
    const text = await pageOf(html);
    // The policy stays first, and the author's own CSS comes last.
    expect(text).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy"/);
    expect(text.endsWith(`</style>\n${html}`)).toBe(true);
    const css = text.slice(text.indexOf("<style>"), text.length - html.length);
    expect(css.match(/<\/style>/g)).toHaveLength(1);

    const guide = STYLE_GUIDE.join("\n");
    for (const name of guide.match(/--[a-z][a-z0-9-]*/g)!) expect(css, name).toContain(`${name}:`);
    const example = [...guide.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1]!.split(" "));
    const named = "content stack stack-sm row spread cols main side page-head sub card flush card-head list list-row divided text title meta list-group list-empty figure facts fact label value amount in out num bars bar track btn secondary soft ghost danger sm block icon-btn fab seg chip ok pill form-grid field input form-actions error-text table-wrap table r sheet sheet-body sheet-head toast-host toast small muted skeleton".split(" ");
    for (const name of new Set([...example, ...named])) {
      expect(css, name).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
      expect(guide, name).toMatch(new RegExp(`(?<![\\w-])${name}(?![\\w-])`));
    }
  });

  it("counts usage for the platform, with no daily limit on runs", async () => {
    const { owner, spaceId } = await appWith(CODE);
    await call(owner, spaceId, "vote", { option: "a" });
    await publish(owner, spaceId, "nonsense(");
    const usage = await appEnv.DB.prepare("SELECT SUM(runs) AS runs, SUM(failures) AS failures FROM code_usage WHERE space_id = ?").bind(spaceId).first();
    expect(usage).toEqual({ runs: 3, failures: 1 });

    // The old cap was 5000 a day.
    await runInDurableObject(stubOf(spaceId), (_, ctx) => {
      ctx.storage.sql.exec("UPDATE meta SET value = 50000 WHERE name = 'runs'");
    });
    expect((await call(owner, spaceId, "vote", { option: "a" })).status).toBe(200);
  });

  it("pauses runs while the owner's credit is used up, and runs again with new credit", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const recheck = () =>
      runInDurableObject(stubOf(spaceId), (instance) => {
        (instance as unknown as { creditCheckedAt: number }).creditCheckedAt = 0;
      });
    await grantCredit(appEnv, { userId: owner.id, amountCents: -200, reason: "test: no credit", grantedBy: "test" });
    await recheck();
    const paused = await call(owner, spaceId, "vote", { option: "a" });
    expect(paused.status).toBe(402);
    expect(JSON.stringify(paused.body)).toContain("credit_exhausted");
    expect((await publish(owner, spaceId, CODE)).status).toBe(402);
    // Refused runs are not counted.
    const runs = await appEnv.DB.prepare("SELECT SUM(runs) AS runs FROM code_usage WHERE space_id = ?").bind(spaceId).first<{ runs: number }>();
    expect(runs?.runs).toBe(1);

    // No waiting for the cache: a refusal is never reused.
    await grantCredit(appEnv, { userId: owner.id, amountCents: 100, reason: "test: more credit", grantedBy: "test" });
    expect((await call(owner, spaceId, "vote", { option: "a" })).status).toBe(200);
  });

  it("stops an app that changes too many values in a day", async () => {
    const { owner, spaceId } = await appWith(`${CODE}
      export const fill = { description: "Write ten values", async run(_, ctx) { for (let i = 0; i < 10; i++) await ctx.state.set("k" + i, Math.random()); } };`);
    const writes = () => runInDurableObject(stubOf(spaceId), (_, ctx) => ctx.storage.sql.exec("SELECT value FROM meta WHERE name = 'writes'").one().value);
    await call(owner, spaceId, "fill");
    await call(owner, spaceId, "vote", { option: "a" });
    expect(await writes()).toBe(11);

    await runInDurableObject(stubOf(spaceId), (_, ctx) => {
      ctx.storage.sql.exec("UPDATE meta SET value = 49995 WHERE name = 'writes'");
    });
    const before = await state(owner, spaceId);
    expect((await call(owner, spaceId, "fill")).status).toBe(429);
    expect(await state(owner, spaceId)).toEqual(before);
    expect(await writes()).toBe(49995);
    // Reading, and writing within what is left, still work.
    expect((await call(owner, spaceId, "me")).status).toBe(200);
    expect((await call(owner, spaceId, "vote", { option: "a" })).status).toBe(200);

    await runInDurableObject(stubOf(spaceId), (_, ctx) => {
      ctx.storage.sql.exec("UPDATE meta SET value = '2000-01-01' WHERE name = 'day'");
    });
    expect((await call(owner, spaceId, "fill")).status).toBe(200);
    expect(await writes()).toBe(10);
  });

  it("replays a retried call instead of running it twice", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const input = { action: "vote", args: { option: "a" } };
    await run(owner, spaceId, "call_action", input, "req-1");
    expect((await run(owner, spaceId, "call_action", input, "req-1")).body).toMatchObject({ replayed: true });
    expect((await state(owner, spaceId)).values).toEqual({ votes: { a: 1 } });
  });

  it("clears the Durable Object of a deleted space, by queue or by sweep", async () => {
    for (const purge of [(id: string) => purgeSpace(appEnv, id), () => sweepPurges(appEnv, 1000)]) {
      const { owner, spaceId } = await appWith(CODE);
      await call(owner, spaceId, "vote", { option: "a" });
      expect((await apiCall(owner, "DELETE", `/spaces/${spaceId}`)).status).toBe(200);
      await purge(spaceId);
      expect(await stubOf(spaceId).info()).toMatchObject({ version: 0, stateSeq: 0, actions: [] });
      expect(await appEnv.DB.prepare("SELECT space_id FROM blob_purge WHERE space_id = ?").bind(spaceId).first()).toBeNull();
    }
    // Every type's purge runs for every deleted space.
    const other = await createFeedingSpace(await signUp("Mom"));
    await expect(purgeSpace(appEnv, other)).resolves.toBeUndefined();
  });

  it("offers the type on the new space page and serves its panel", async () => {
    const owner = await signUp("Owner");
    const page = await (await request("/spaces/new", { headers: { cookie: owner.cookie } })).text();
    expect(page).toContain('value="app"');
    const empty = await run(owner, await createAppSpace(owner), "list_actions");
    expect(empty.body.result).toMatchObject({ version: 0, actions: [] });
  });
});
