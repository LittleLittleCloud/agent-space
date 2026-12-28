import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";

import { addMember, apiCall, callTool, connectAgent, listTools, request, rpc, signUp, type TestUser } from "./helpers";

type Frame = { type: string; id?: string; method?: string; params?: Record<string, any>; settings?: Record<string, boolean> };

async function createMachineSpace(owner: TestUser) {
  const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { type: "machine", name: "Home lab", displayName: "Owner", timezone: "Asia/Shanghai", locale: "en" });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}

async function addAndPair(owner: TestUser, spaceId: string, name = "Studio PC") {
  const added = await apiCall<{ id: string; pairingCode: string; command: string }>(owner, "POST", `/spaces/${spaceId}/machines`, { name });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  const paired = await request("/machines/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: added.body.pairingCode.toLowerCase(), host: { hostname: "studio", os: "linux", arch: "x64" } }),
  });
  expect(paired.status, await paired.clone().text()).toBe(200);
  const body = await paired.json<{ machineId: string; secret: string }>();
  return { ...body, code: added.body.pairingCode, command: added.body.command };
}

/** A stand-in for the connector: answers requests with `handler` and records every frame it got. */
async function connect(machineId: string, secret: string, handler: (frame: Frame) => unknown = () => ({})) {
  const response = await request(`/machines/${machineId}/connect`, { headers: { upgrade: "websocket", authorization: `Bearer ${secret}` } });
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  ws.accept();
  const frames: Frame[] = [];
  ws.addEventListener("message", (event) => {
    const frame = JSON.parse(event.data as string) as Frame;
    frames.push(frame);
    if (frame.type === "request") {
      Promise.resolve(handler(frame)).then(
        (result) => ws.send(JSON.stringify({ type: "response", id: frame.id, result })),
        (error: Error) => ws.send(JSON.stringify({ type: "response", id: frame.id, error: { code: "busy", message: error.message } })),
      );
    }
  });
  return { ws, frames };
}

/** What the Worker does with a frame finishes some time after it is sent: retry the checks until they hold. */
const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5000, interval: 20 });

describe("machine space", () => {
  it("pairs a computer once with a one-time code", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const member = await addMember(owner, spaceId, "member", "Sam");

    const denied = await apiCall(member, "POST", `/spaces/${spaceId}/machines`, { name: "Nope" });
    expect(denied.status).toBe(403);

    const { machineId, secret, code, command } = await addAndPair(owner, spaceId);
    expect(command).toContain(code);
    expect(secret.length).toBeGreaterThan(30);

    const again = await request("/machines/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    expect(again.status).toBe(404);

    const list = await apiCall<{ machines: any[] }>(member, "GET", `/spaces/${spaceId}/machines`);
    expect(list.body.machines).toMatchObject([{ id: machineId, name: "Studio PC", paired: true, online: false, host: { hostname: "studio" } }]);

    const wrong = await request(`/machines/${machineId}/connect`, { headers: { upgrade: "websocket", authorization: "Bearer nope" } });
    expect(wrong.status).toBe(401);
  });

  it("runs commands through the connector with roles, activity and offline errors", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const member = await addMember(owner, spaceId, "member", "Sam");
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const { machineId, secret } = await addAndPair(owner, spaceId);
    const memberToken = await connectAgent(member, spaceId);
    const path = `/mcp/spaces/${spaceId}`;

    const tools = await listTools(memberToken, path);
    expect(tools.map((t) => t.name).sort()).toEqual(["browser", "computer", "desktop", "diagnose", "exec", "exec_kill", "exec_output", "get_activity", "get_space", "power", "status"]);
    expect(tools.find((t) => t.name === "exec")?.annotations).toMatchObject({ destructiveHint: true, openWorldHint: true });

    const offline = await callTool(memberToken, path, "exec", { command: "ls" });
    expect(offline).toMatchObject({ isError: true, value: { error: { code: "unavailable", reason: "machine_offline" } } });

    const { ws, frames } = await connect(machineId, secret, (frame) => {
      if (frame.method === "exec") return { jobId: "job-1", status: "exited", exitCode: 0, output: "hello\n", nextOffset: 6 };
      if (frame.method === "status") return { container: "running", jobs: [] };
      if (frame.method === "power") return { accepted: true };
      if (frame.method === "diagnose") return { summary: "All checks passed.", checks: [{ id: "docker", status: "ok" }] };
      return {};
    });
    await eventually(() => expect(frames[0]).toEqual({ type: "config", settings: { network: true, gpu: false, backend: "docker", desktop: false, browser: false } }));

    const ran = await callTool(memberToken, path, "exec", { command: "echo hello", wait: 5 });
    expect(ran.isError).toBe(false);
    expect(ran.value).toMatchObject({ machine: "Studio PC", jobId: "job-1", exitCode: 0, output: "hello\n" });
    const request_ = frames.find((f) => f.method === "exec")!;
    expect(request_.params).toMatchObject({ command: "echo hello", wait: 5, actor: { displayName: "Sam" } });

    const status = await callTool(memberToken, path, "status", { machine: "studio pc" });
    expect(status.value).toMatchObject({ machine: { online: true }, live: { container: "running" } });

    const diagnosed = await callTool(memberToken, path, "diagnose", {});
    expect(diagnosed.value).toMatchObject({ online: true, machine: { name: "Studio PC" }, summary: "All checks passed.", checks: [{ id: "docker" }] });

    const viewerToken = await connectAgent(viewer, spaceId);
    expect((await callTool(viewerToken, path, "exec", { command: "ls" })).value.error.code).toBe("forbidden");
    expect((await callTool(viewerToken, path, "status")).value.machines[0]).toMatchObject({ name: "Studio PC", online: true });

    expect((await callTool(memberToken, path, "power", { action: "reboot", confirm: true })).value.error.code).toBe("forbidden");
    const ownerToken = await connectAgent(owner, spaceId);
    // Without confirm the MCP SDK rejects the arguments before the tool runs.
    const unconfirmed = await (await rpc(ownerToken, path, "tools/call", { name: "power", arguments: { action: "reboot" } })).json<{ result: { isError: boolean; content: { text: string }[] } }>();
    expect(unconfirmed.result.isError).toBe(true);
    expect(unconfirmed.result.content[0]!.text).toContain("confirm");
    const rebooted = await callTool(ownerToken, path, "power", { action: "reboot", confirm: true });
    expect(rebooted.value).toMatchObject({ action: "reboot", accepted: true });

    const activity = await apiCall<{ items: { summary: string; notify: boolean }[] }>(owner, "GET", `/spaces/${spaceId}/activity`);
    const summaries = activity.body.items.map((i) => i.summary);
    expect(summaries).toContain("Sam ran on Studio PC: echo hello");
    expect(summaries).toContain("Owner asked Studio PC to restart");
    // The exec and the restart; not the one while offline, nor status and diagnose.
    expect(await env.DB.prepare("SELECT quantity FROM usage_meter WHERE space_id = ? AND meter = 'machine_calls'").bind(spaceId).first("quantity")).toBe(2);
    ws.close();
  });

  it("records how long the site waited for the computer", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const { machineId, secret } = await addAndPair(owner, spaceId);
    const { ws } = await connect(machineId, secret, () => new Promise((resolve) => setTimeout(() => resolve({ jobId: "job-1", status: "exited", exitCode: 0, output: "", nextOffset: 0 }), 900)));
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/tools/exec`, { input: { command: "sleep 1" } })).status).toBe(200);
    expect(await env.DB.prepare("SELECT quantity FROM usage_meter WHERE space_id = ? AND meter = 'machine_call_seconds'").bind(spaceId).first("quantity")).toBe(1);
    ws.close();
  });

  it("records a finished background job for whoever started it and notifies", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const { machineId, secret } = await addAndPair(owner, spaceId);
    const { ws } = await connect(machineId, secret);
    ws.send(
      JSON.stringify({
        type: "job_finished",
        job: { id: "job-9", command: "python train.py", status: "exited", exitCode: 0, durationMs: 3 * 3600_000 + 12 * 60_000, actor: { userId: owner.id, displayName: "Owner", via: "Claude", connectionId: null } },
      }),
    );
    ws.send(
      JSON.stringify({
        type: "hello",
        info: { hostname: "studio", connectorVersion: "0.1.0", workspace: "/home/me/AgentSpace/Studio PC", shares: [{ name: "datasets", write: false }, { name: "../etc", write: true }, { name: "out", write: true }] },
      }),
    );
    await eventually(async () => {
      const activity = await apiCall<{ items: { summary: string; via: string }[] }>(owner, "GET", `/spaces/${spaceId}/activity`);
      expect(activity.body.items.at(-1)).toMatchObject({ summary: "Job finished on Studio PC: python train.py (exit code 0, took 3 h 12 min)", via: "Claude" });
    });
    const list = await eventually(async () => {
      const listed = await apiCall<{ machines: any[] }>(owner, "GET", `/spaces/${spaceId}/machines`);
      expect(listed.body.machines[0].host).toMatchObject({ connectorVersion: "0.1.0", workspace: "/home/me/AgentSpace/Studio PC" });
      return listed;
    });
    // Names that aren't safe path segments are dropped.
    expect(list.body.machines[0].host.shares).toEqual([{ name: "datasets", write: false }, { name: "out", write: true }]);
    ws.close();
  });

  it("shows the settings the computer reports, refuses changes from the space and disconnects a removed machine", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const { machineId, secret } = await addAndPair(owner, spaceId);
    const { ws } = await connect(machineId, secret);
    let closed = false;
    ws.addEventListener("close", () => (closed = true));

    // Settings are chosen at the computer (msc set, msc allow shell); msc reports them in hello.
    ws.send(JSON.stringify({ type: "hello", info: { hostname: "studio", settings: { network: false, gpu: true, backend: "host" }, computer: "host", browser: "nope" } }));
    const listed = await eventually(async () => {
      const machines = await apiCall<{ machines: any[] }>(owner, "GET", `/spaces/${spaceId}/machines`);
      expect(machines.body.machines[0].settings).toEqual({ network: false, gpu: true, backend: "host", desktop: false, browser: false });
      return machines;
    });
    expect(listed.body.machines[0].host.settings).toEqual({ network: false, gpu: true, backend: "host", desktop: false, browser: false });
    const ownerToken = await connectAgent(owner, spaceId);
    expect((await callTool(ownerToken, `/mcp/spaces/${spaceId}`, "status", {})).value.machines[0].settings).toEqual({ network: false, gpu: true, backend: "host", desktop: false, browser: false });
    // Computer and browser use as msc reports them (only "host" or "vm"; anything else is dropped), for the card and status.
    expect(listed.body.machines[0].host).toMatchObject({ computer: "host" });
    expect(listed.body.machines[0].host.browser).toBeUndefined();
    expect((await callTool(ownerToken, `/mcp/spaces/${spaceId}`, "status", {})).value.machines[0]).toMatchObject({ computer: "host", browser: null });
    // Turning one off at the computer sends hello again without it.
    ws.send(JSON.stringify({ type: "hello", info: { hostname: "studio", settings: { network: false, gpu: true, backend: "host" }, browser: "host" } }));
    await eventually(async () => {
      expect((await apiCall<{ machines: any[] }>(owner, "GET", `/spaces/${spaceId}/machines`)).body.machines[0].host).toMatchObject({ browser: "host" });
    });
    expect((await apiCall<{ machines: any[] }>(owner, "GET", `/spaces/${spaceId}/machines`)).body.machines[0].host.computer).toBeUndefined();

    // The space can no longer change them; renaming still works.
    const patched = await apiCall(owner, "PATCH", `/spaces/${spaceId}/machines/${machineId}`, { settings: { network: true } });
    expect(patched.status).toBe(400);
    expect((await apiCall(owner, "PATCH", `/spaces/${spaceId}/machines/${machineId}`, { name: "Studio" })).status).toBe(200);
    expect((await apiCall<{ machines: any[] }>(owner, "GET", `/spaces/${spaceId}/machines`)).body.machines[0]).toMatchObject({ name: "Studio", settings: { network: false } });

    const removed = await apiCall(owner, "DELETE", `/spaces/${spaceId}/machines/${machineId}`, {});
    expect(removed.status).toBe(200);
    await eventually(() => expect(closed).toBe(true));
    const again = await request(`/machines/${machineId}/connect`, { headers: { upgrade: "websocket", authorization: `Bearer ${secret}` } });
    expect(again.status).toBe(401);
    expect((await apiCall<{ machines: unknown[] }>(owner, "GET", `/spaces/${spaceId}/machines`)).body.machines).toEqual([]);
  });

  it("pairs from the computer: the connector shows a code, the owner enters it, the connector gets its secret", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const member = await addMember(owner, spaceId, "member", "Sam");
    const post = (path: string, body: unknown) => request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    const asked = await post("/machines/requests", { host: { hostname: "omen", os: "Windows 10.0.26100", arch: "x64", connectorVersion: "0.9.0" } });
    expect(asked.status).toBe(201);
    const ask = await asked.json<{ requestId: string; code: string; token: string; expiresAt: number; url: string }>();
    expect(ask.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(ask.url).toContain("/spaces");

    const poll = () => post(`/machines/requests/${ask.requestId}/poll`, { token: ask.token });
    expect(await (await poll()).json()).toMatchObject({ status: "pending" });
    expect((await post(`/machines/requests/${ask.requestId}/poll`, { token: "wrong-token-123" })).status).toBe(404);

    expect((await apiCall(member, "POST", `/spaces/${spaceId}/machines/claim`, { code: ask.code })).status).toBe(403);
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/machines/claim`, { code: "ZZZZ-ZZZZ" })).status).toBe(404);
    const claimed = await apiCall<{ id: string; name: string; host: { hostname: string } }>(owner, "POST", `/spaces/${spaceId}/machines/claim`, { code: ask.code.toLowerCase() });
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(201);
    expect(claimed.body).toMatchObject({ name: "omen", host: { hostname: "omen" } });
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/machines/claim`, { code: ask.code })).status).toBe(404);

    const approved = await (await poll()).json<{ status: string; machineId: string; name: string; secret: string; spaceName: string }>();
    expect(approved).toMatchObject({ status: "approved", machineId: claimed.body.id, name: "omen", spaceName: "Home lab" });
    expect(approved.secret.length).toBeGreaterThan(30);
    expect((await poll()).status).toBe(404); // the secret is handed out once

    const check = await request(`/machines/${approved.machineId}/check`, { headers: { authorization: `Bearer ${approved.secret}` } });
    expect(check.status).toBe(200);
    expect(await check.json()).toMatchObject({ name: "omen", settings: { backend: "docker" } });
    expect((await request(`/machines/${approved.machineId}/check`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);

    const { ws } = await connect(approved.machineId, approved.secret);
    const list = await apiCall<{ machines: any[] }>(owner, "GET", `/spaces/${spaceId}/machines`);
    expect(list.body.machines[0]).toMatchObject({ name: "omen", paired: true, online: true, host: { hostname: "omen" } });
    const activity = await apiCall<{ items: { summary: string }[] }>(owner, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.map((i) => i.summary)).toContain("Machine omen is now connected to omen");
    ws.close();
  });

  it("serves connector downloads, install scripts and offline diagnosis", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const added = await apiCall<{ commands: { unix: string; windows: string }; connector: { downloads: { target: string; url: string }[] } }>(owner, "POST", `/spaces/${spaceId}/machines`, { name: "Mac" });
    expect(added.body.commands.unix).toMatch(/^curl -fsSL .*\/connector\/install\.sh \| sh -s -- pair [0-9A-Z]{4}-[0-9A-Z]{4} --server /);
    expect(added.body.commands.windows).toContain("/connector/install.ps1");
    expect(added.body.connector.downloads.map((d) => d.target)).toContain("osx-arm64");

    // Nothing published yet: no version, and downloads say so instead of failing oddly.
    expect(await (await request("/connector/latest")).json()).toEqual({ version: null });
    expect((await request("/connector/download/osx-arm64")).status).toBe(503);

    await env.MSC.put("msc/0.20.1/msc-osx-arm64", "mac binary");
    await env.MSC.put("msc/0.20.1/msc-win-x64.exe", "windows binary");
    await env.MSC.put("msc/latest.json", JSON.stringify({ version: "0.20.1" }));

    const download = await request("/connector/download/osx-arm64");
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain('filename="msc-osx-arm64"');
    expect(download.headers.get("x-msc-version")).toBe("0.20.1");
    expect(await download.text()).toBe("mac binary");
    expect(await (await request("/connector/download/win-x64")).text()).toBe("windows binary");
    expect((await request("/connector/download/linux-x64")).status).toBe(503);
    expect((await request("/connector/download/plan9")).status).toBe(404);

    // One release by version: what msc builds the Docker work image with.
    await env.MSC.put("msc/0.19.0/msc-linux-arm64", "old linux binary");
    const pinned = await request("/connector/download/linux-arm64?version=0.19.0");
    expect(pinned.headers.get("x-msc-version")).toBe("0.19.0");
    expect(await pinned.text()).toBe("old linux binary");
    expect((await request("/connector/download/linux-x64?version=0.19.0")).status).toBe(404);
    expect((await request("/connector/download/linux-arm64?version=../latest.json")).status).toBe(400);

    expect(await (await request("/connector/latest")).json()).toEqual({ version: "0.20.1" });
    const listed = await apiCall<{ connector: { latestVersion: string | null } }>(owner, "GET", `/spaces/${spaceId}/machines`);
    expect(listed.body.connector.latestVersion).toBe("0.20.1");

    const sh = await (await request("/connector/install.sh")).text();
    expect(sh).toContain("/connector/download/$os-$arch");
    expect(sh.startsWith("#!/bin/sh")).toBe(true);
    expect(await (await request("/connector/install.ps1")).text()).toContain("/connector/download/win-$arch");

    const ownerToken = await connectAgent(owner, spaceId);
    const diagnosed = await callTool(ownerToken, `/mcp/spaces/${spaceId}`, "diagnose", { machine: "Mac" });
    expect(diagnosed.value).toMatchObject({ online: false, summary: "Not paired yet." });

    const patched = await apiCall(owner, "PATCH", `/spaces/${spaceId}/machines/${(await apiCall<{ machines: { id: string }[] }>(owner, "GET", `/spaces/${spaceId}/machines`)).body.machines[0]!.id}`, { settings: { backend: "host" } });
    expect(patched.status).toBe(400); // settings are chosen at the computer
  });

  it("rate-limits pairing with Cloudflare's rate limiter: 429 with Retry-After", async () => {
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    const ask = () => request("/machines/requests", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ host: { hostname: "x" } }) });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await ask()).status);
    expect(statuses.slice(0, 10).every((s) => s === 201)).toBe(true);
    const limited = await ask();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(await limited.json()).toMatchObject({ error: { code: "rate_limited", retryAfter: 60 } });
    // Another address isn't affected.
    const other = await request("/machines/requests", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.7" }, body: JSON.stringify({}) });
    expect(other.status).toBe(201);

    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const claims: number[] = [];
    for (let i = 0; i < 11; i++) claims.push((await apiCall(owner, "POST", `/spaces/${spaceId}/machines/claim`, { code: "ZZZZ-ZZZZ" })).status);
    expect(claims.slice(0, 10).every((s) => s === 404)).toBe(true);
    expect(claims[10]).toBe(429);
  });

  it("relays computer and browser use to admins, with screenshots as images", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const member = await addMember(owner, spaceId, "member", "Sam");
    const { machineId, secret } = await addAndPair(owner, spaceId);
    const path = `/mcp/spaces/${spaceId}`;
    const { ws, frames } = await connect(machineId, secret, (frame) => {
      const p = frame.params!;
      if (frame.method === "computer" && p.action === "screenshot") return { image: { data: "aGVsbG8=", mimeType: "image/jpeg" }, width: 1280, height: 800 };
      if (frame.method === "browser" && p.action === "snapshot") return { spaceId: 7, url: "https://example.com/", snapshot: "textbox [ref=21]" };
      if (frame.method === "browser" && p.action === "click") return Promise.reject(new Error("off"));
      return { ok: true };
    });
    const ownerToken = await connectAgent(owner, spaceId);

    const shot = await (await rpc(ownerToken, path, "tools/call", { name: "computer", arguments: { action: "screenshot" } })).json<{ result: { content: any[] } }>();
    expect(JSON.parse(shot.result.content[0].text)).toMatchObject({ machine: "Studio PC", action: "screenshot", width: 1280, height: 800 });
    expect(JSON.parse(shot.result.content[0].text).image).toBeUndefined();
    expect(shot.result.content[1]).toEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" });

    await callTool(ownerToken, path, "computer", { action: "double_click", coordinate: [10, 20] });
    await callTool(ownerToken, path, "computer", { action: "scroll", coordinate: [5, 6], scroll_direction: "up", scroll_amount: 2 });
    await callTool(ownerToken, path, "computer", { action: "left_click_drag", start_coordinate: [1, 2], coordinate: [3, 4] });
    await callTool(ownerToken, path, "computer", { action: "key", text: "cmd+s" });
    const sent = frames.filter((f) => f.method === "computer").map((f) => { const { actor, ...rest } = f.params!; return rest; });
    expect(sent).toEqual([
      { action: "screenshot" },
      { action: "click", x: 10, y: 20, button: "left", count: 2 },
      { action: "scroll", x: 5, y: 6, dx: 0, dy: -2 },
      { action: "drag", x: 1, y: 2, toX: 3, toY: 4 },
      { action: "key", keys: "cmd+s" },
    ]);
    expect((await callTool(ownerToken, path, "computer", { action: "left_click" })).value.error.code).toBe("invalid_input");

    const snap = await callTool(ownerToken, path, "browser", { action: "snapshot", full: true });
    expect(snap.value).toMatchObject({ action: "snapshot", snapshot: "textbox [ref=21]", spaceId: 7 });
    expect(frames.find((f) => f.method === "browser")!.params).toMatchObject({ action: "snapshot", full: true, actor: { displayName: "Owner" } });
    expect((await callTool(ownerToken, path, "browser", { action: "goto" })).value.error.code).toBe("invalid_input");
    expect((await callTool(ownerToken, path, "browser", { action: "click", target: "@21" })).isError).toBe(true);

    const memberToken = await connectAgent(member, spaceId);
    expect((await callTool(memberToken, path, "computer", { action: "screenshot" })).value.error.code).toBe("forbidden");
    expect((await callTool(memberToken, path, "browser", { action: "open" })).value.error.code).toBe("forbidden");
    ws.close();
  });

  it("lets admins manage computers: add, pair, settings, remove and power", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const admin = await addMember(owner, spaceId, "admin", "Ada");
    const member = await addMember(owner, spaceId, "member", "Sam");

    const added = await apiCall<{ id: string; pairingCode: string }>(admin, "POST", `/spaces/${spaceId}/machines`, { name: "Lab box" });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect((await apiCall(admin, "POST", `/spaces/${spaceId}/machines/${added.body.id}/pairing`, {})).status).toBe(200);
    expect((await apiCall(member, "POST", `/spaces/${spaceId}/machines`, { name: "Nope" })).status).toBe(403);

    const asked = await request("/machines/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ host: { hostname: "omen" } }) });
    const { code } = await asked.json<{ code: string }>();
    expect((await apiCall(admin, "POST", `/spaces/${spaceId}/machines/claim`, { code })).status).toBe(201);

    const { machineId, secret } = await addAndPair(owner, spaceId, "Studio PC");
    const { ws } = await connect(machineId, secret, (frame) => (frame.method === "power" ? { accepted: true } : {}));
    const adminToken = await connectAgent(admin, spaceId);
    expect((await callTool(adminToken, `/mcp/spaces/${spaceId}`, "power", { machine: "Studio PC", action: "lock", confirm: true })).value).toMatchObject({ accepted: true });
    const memberToken = await connectAgent(member, spaceId);
    expect((await callTool(memberToken, `/mcp/spaces/${spaceId}`, "power", { machine: "Studio PC", action: "lock", confirm: true })).value.error.code).toBe("forbidden");
    ws.close();

    expect((await apiCall(admin, "PATCH", `/spaces/${spaceId}/machines/${added.body.id}`, { name: "Studio" })).status).toBe(200);
    expect((await apiCall(member, "PATCH", `/spaces/${spaceId}/machines/${added.body.id}`, { name: "Mine" })).status).toBe(403);
    expect((await apiCall(member, "DELETE", `/spaces/${spaceId}/machines/${added.body.id}`, {})).status).toBe(403);
    expect((await apiCall(admin, "DELETE", `/spaces/${spaceId}/machines/${added.body.id}`, {})).status).toBe(200);
  });

  it("relays a remote desktop: tickets by role, VNC bytes both ways, takeover and usage", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const { machineId, secret } = await addAndPair(owner, spaceId);
    const { ws, frames } = await connect(machineId, secret, (frame) =>
      frame.method === "computer" ? { ok: true } : frame.method === "browser" ? { where: "container", page: "p1", url: "https://example.com/login", handedOff: true } : {},
    );
    const path = `/mcp/spaces/${spaceId}`;

    // No desktop reported yet: nothing to open.
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/machines/${machineId}/desktop`, {})).status).toBe(503);
    ws.send(JSON.stringify({ type: "hello", info: { hostname: "studio", computer: "container", browser: "container", desktop: "container", settings: { network: true, gpu: false, backend: "docker", desktop: true, browser: true } } }));
    await eventually(async () => {
      const listed = await apiCall<{ machines: any[] }>(owner, "GET", `/spaces/${spaceId}/machines`);
      expect(listed.body.machines[0].host).toMatchObject({ computer: "container", browser: "container", desktop: "container" });
      expect(listed.body.machines[0].settings).toMatchObject({ desktop: true });
    });

    // A viewer may watch only; the owner may take over.
    const watching = await apiCall<{ sid: string; token: string; mode: string; socket: string }>(viewer, "POST", `/spaces/${spaceId}/machines/${machineId}/desktop`, {});
    expect(watching.status).toBe(201);
    expect(watching.body).toMatchObject({ mode: "view", socket: `/machines/${machineId}/desktop/view` });
    const opened = await apiCall<{ sid: string; token: string; mode: string; socket: string }>(owner, "POST", `/spaces/${spaceId}/machines/${machineId}/desktop`, {});
    expect(opened.body.mode).toBe("control");

    const viewerSocket = (token: string) =>
      request(`/machines/${machineId}/desktop/view`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `binary, ${token}` } });
    expect((await request(`/machines/${machineId}/desktop/view`, { headers: { upgrade: "websocket" } })).status).toBe(401);
    expect((await viewerSocket("not-a-ticket")).status).toBe(403);
    const upgraded = await viewerSocket(opened.body.token);
    expect(upgraded.status).toBe(101);
    expect(upgraded.headers.get("sec-websocket-protocol")).toBe("binary");
    // Single use.
    expect((await viewerSocket(opened.body.token)).status).toBe(403);
    const view = upgraded.webSocket!;
    view.accept();
    const seen: number[][] = [];
    // Binary frames arrive as Blobs on these test sockets (noVNC asks for ArrayBuffers).
    const bytes = async (data: unknown) => [...new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : (data as ArrayBuffer))];
    view.addEventListener("message", async (event) => seen.push(await bytes(event.data)));
    let viewClosed = false;
    view.addEventListener("close", () => (viewClosed = true));

    // The connector is asked to open the session, then dials in with the machine secret.
    await eventually(() => expect(frames.find((f) => f.method === "desktop_open")?.params).toEqual({ sid: opened.body.sid, mode: "control" }));
    const deskUrl = `/machines/${machineId}/desktop/${opened.body.sid}/connect`;
    expect((await request(deskUrl, { headers: { upgrade: "websocket", authorization: "Bearer nope" } })).status).toBe(401);
    expect((await request(`/machines/${machineId}/desktop/nope/connect`, { headers: { upgrade: "websocket", authorization: `Bearer ${secret}` } })).status).toBe(404);
    const dialed = await request(deskUrl, { headers: { upgrade: "websocket", authorization: `Bearer ${secret}` } });
    expect(dialed.status).toBe(101);
    const stream = dialed.webSocket!;
    stream.accept();
    const fromViewer: number[][] = [];
    stream.addEventListener("message", async (event) => fromViewer.push(await bytes(event.data)));
    let streamClosed = false;
    stream.addEventListener("close", () => (streamClosed = true));

    stream.send(new TextEncoder().encode("RFB 003.008\n"));
    await eventually(() => expect(new TextDecoder().decode(new Uint8Array(seen[0]!))).toBe("RFB 003.008\n"));
    view.send(new Uint8Array([3, 0, 0, 0, 0, 0, 5, 0, 3, 32]));
    await eventually(() => expect(fromViewer[0]).toEqual([3, 0, 0, 0, 0, 0, 5, 0, 3, 32]));

    // The control socket stayed: tools still reach the connector, and status lists the session.
    const ownerToken = await connectAgent(owner, spaceId);
    const status = await callTool(ownerToken, path, "status", { machine: machineId });
    expect(status.value.desktop).toMatchObject({ viewers: [{ name: "Owner" }], controlledBy: null });
    expect(status.value.desktop.link).toContain(`/spaces/${spaceId}/desktop?machine=${machineId}`);

    // Viewers can't take over; the owner can, and the agent's mouse and keyboard wait meanwhile.
    expect((await apiCall(viewer, "POST", `/spaces/${spaceId}/machines/${machineId}/desktop/${opened.body.sid}/control`, { on: true })).status).toBe(403);
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/machines/${machineId}/desktop/${opened.body.sid}/control`, { on: true })).status).toBe(200);
    const blocked = await callTool(ownerToken, path, "computer", { action: "left_click", coordinate: [10, 10] });
    expect(blocked.value.error).toMatchObject({ code: "conflict" });
    expect(blocked.value.error.message).toContain("Owner has taken over");
    expect((await callTool(ownerToken, path, "computer", { action: "screenshot" })).isError).toBe(false);
    expect((await callTool(ownerToken, path, "status", { machine: machineId })).value.desktop.controlledBy).toMatchObject({ name: "Owner" });
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/machines/${machineId}/desktop/${opened.body.sid}/control`, { on: false })).status).toBe(200);
    expect((await callTool(ownerToken, path, "computer", { action: "left_click", coordinate: [10, 10] })).isError).toBe(false);

    // The desktop tool hands the link to a person and tells the others.
    const handed = await callTool(ownerToken, path, "desktop", { reason: "Sign in to GitHub" });
    expect(handed.value).toMatchObject({ machine: "Studio PC", link: expect.stringContaining("/desktop?machine=") });
    // So does a browser handoff in the container (Chrome is on that desktop).
    const browserHanded = await callTool(ownerToken, path, "browser", { action: "handoff" });
    expect(browserHanded.value).toMatchObject({ machine: "Studio PC", where: "container", handedOff: true, desktop: expect.stringContaining(`/spaces/${spaceId}/desktop?machine=${machineId}`) });

    // The viewer leaving ends the session: the stream closes, the length is recorded.
    view.close(1000, "bye");
    await eventually(() => expect(streamClosed).toBe(true));
    await eventually(async () => {
      const meters = await env.DB.prepare("SELECT meter, quantity FROM usage_meter WHERE space_id = ? AND meter LIKE 'desktop%' OR (space_id = ? AND meter LIKE 'machine_do%')")
        .bind(spaceId, spaceId)
        .all<{ meter: string; quantity: number }>();
      const by = Object.fromEntries(meters.results.map((r) => [r.meter, r.quantity]));
      expect(by.desktop_seconds).toBeGreaterThanOrEqual(1);
      expect(by.machine_do_messages).toBeGreaterThanOrEqual(2);
    });
    const activity = await apiCall<{ items: { summary: string }[] }>(owner, "GET", `/spaces/${spaceId}/activity`);
    const summaries = activity.body.items.map((i) => i.summary);
    expect(summaries).toContain("Owner opened the remote desktop of Studio PC");
    expect(summaries).toContain("Owner took over the mouse and keyboard of Studio PC");
    expect(summaries).toContain("Owner handed back the mouse and keyboard of Studio PC");
    expect(summaries).toContain("Owner needs a person on the remote desktop of Studio PC: Sign in to GitHub");
    expect(summaries).toContain("Owner needs a person on the remote desktop of Studio PC: finish this step in the browser (sign-in, captcha…), then tell the agent");
    await eventually(async () => {
      const items = (await apiCall<{ items: { summary: string }[] }>(owner, "GET", `/spaces/${spaceId}/activity`)).body.items;
      expect(items.some((i) => i.summary.startsWith("Owner closed the remote desktop of Studio PC"))).toBe(true);
    });
    await eventually(() => expect(viewClosed).toBe(true));
    expect((await callTool(ownerToken, path, "status", { machine: machineId })).value.machine.online).toBe(true);
    ws.close();
  }, 30_000);
});
