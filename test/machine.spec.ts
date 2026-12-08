import { describe, expect, it } from "vitest";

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

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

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
    expect(tools.map((t) => t.name).sort()).toEqual(["exec", "exec_kill", "exec_output", "get_activity", "get_space", "power", "status"]);
    expect(tools.find((t) => t.name === "exec")?.annotations).toMatchObject({ destructiveHint: true, openWorldHint: true });

    const offline = await callTool(memberToken, path, "exec", { command: "ls" });
    expect(offline).toMatchObject({ isError: true, value: { error: { code: "unavailable", reason: "machine_offline" } } });

    const { ws, frames } = await connect(machineId, secret, (frame) => {
      if (frame.method === "exec") return { jobId: "job-1", status: "exited", exitCode: 0, output: "hello\n", nextOffset: 6 };
      if (frame.method === "status") return { container: "running", jobs: [] };
      if (frame.method === "power") return { accepted: true };
      return {};
    });
    await settle();
    expect(frames[0]).toEqual({ type: "config", settings: { network: true, gpu: false } });

    const ran = await callTool(memberToken, path, "exec", { command: "echo hello", wait: 5 });
    expect(ran.isError).toBe(false);
    expect(ran.value).toMatchObject({ machine: "Studio PC", jobId: "job-1", exitCode: 0, output: "hello\n" });
    const request_ = frames.find((f) => f.method === "exec")!;
    expect(request_.params).toMatchObject({ command: "echo hello", wait: 5, actor: { displayName: "Sam" } });

    const status = await callTool(memberToken, path, "status", { machine: "studio pc" });
    expect(status.value).toMatchObject({ machine: { online: true }, live: { container: "running" } });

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
    await settle();
    const activity = await apiCall<{ items: { summary: string; via: string }[] }>(owner, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.at(-1)).toMatchObject({ summary: "Job finished on Studio PC: python train.py (exit code 0, took 3 h 12 min)", via: "Claude" });
    const list = await apiCall<{ machines: any[] }>(owner, "GET", `/spaces/${spaceId}/machines`);
    expect(list.body.machines[0].host).toMatchObject({ connectorVersion: "0.1.0", workspace: "/home/me/AgentSpace/Studio PC" });
    // Names that aren't safe path segments are dropped.
    expect(list.body.machines[0].host.shares).toEqual([{ name: "datasets", write: false }, { name: "out", write: true }]);
    ws.close();
  });

  it("pushes settings changes and disconnects a removed machine", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createMachineSpace(owner);
    const { machineId, secret } = await addAndPair(owner, spaceId);
    const { ws, frames } = await connect(machineId, secret);
    let closed = false;
    ws.addEventListener("close", () => (closed = true));

    const patched = await apiCall(owner, "PATCH", `/spaces/${spaceId}/machines/${machineId}`, { settings: { network: false } });
    expect(patched.status).toBe(200);
    await settle();
    expect(frames.at(-1)).toEqual({ type: "config", settings: { network: false, gpu: false } });

    const removed = await apiCall(owner, "DELETE", `/spaces/${spaceId}/machines/${machineId}`, {});
    expect(removed.status).toBe(200);
    await settle();
    expect(closed).toBe(true);
    const again = await request(`/machines/${machineId}/connect`, { headers: { upgrade: "websocket", authorization: `Bearer ${secret}` } });
    expect(again.status).toBe(401);
    expect((await apiCall<{ machines: unknown[] }>(owner, "GET", `/spaces/${spaceId}/machines`)).body.machines).toEqual([]);
  });
});
