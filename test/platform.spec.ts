import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { addMember, apiCall, createFeedingSpace, request, signUp } from "./helpers";

describe("spaces and membership", () => {
  it("creates a space with the creator as sole owner", async () => {
    const owner = await signUp("Mom");
    const spaceId = await createFeedingSpace(owner);
    const listed = await apiCall<{ spaces: { id: string; role: string; type: string }[] }>(owner, "GET", "/spaces");
    expect(listed.body.spaces).toEqual([expect.objectContaining({ id: spaceId, role: "owner", type: "feeding" })]);
    const detail = await apiCall<{ members: { role: string; displayName: string }[]; mcp: { space: string } }>(owner, "GET", `/spaces/${spaceId}`);
    expect(detail.body.members).toEqual([expect.objectContaining({ role: "owner", displayName: "妈妈" })]);
    expect(detail.body.mcp.space).toBe(`http://localhost:8787/mcp/spaces/${spaceId}`);
  });

  it("rejects unknown types, bad time zones and invalid settings", async () => {
    const owner = await signUp("Mom");
    const base = { name: "x", displayName: "x", timezone: "Asia/Shanghai" };
    expect((await apiCall(owner, "POST", "/spaces", { ...base, type: "nope" })).status).toBe(400);
    expect((await apiCall(owner, "POST", "/spaces", { ...base, type: "feeding", timezone: "Mars/Base" })).status).toBe(400);
    expect((await apiCall(owner, "POST", "/spaces", { ...base, type: "feeding", settings: { volumeUnit: "cups" } })).status).toBe(400);
  });

  it("stores and serves canonical time zone names, which every browser accepts", async () => {
    const owner = await signUp("Mom");
    const base = { type: "feeding", name: "x", displayName: "x" };
    const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { ...base, timezone: "PST" });
    expect(created.status).toBe(201);
    const timezoneOf = async (id: string) =>
      (await apiCall<{ spaces: { id: string; timezone: string }[] }>(owner, "GET", "/spaces")).body.spaces.find((s) => s.id === id)?.timezone;
    expect(await timezoneOf(created.body.id)).toBe("America/Los_Angeles");

    expect((await apiCall(owner, "PATCH", `/spaces/${created.body.id}`, { timezone: "utc" })).status).toBe(200);
    expect(await timezoneOf(created.body.id)).toBe("UTC");

    // Spaces saved before canonicalization are served canonically too.
    await env.DB.prepare("UPDATE space SET timezone = 'PST' WHERE id = ?").bind(created.body.id).run();
    expect(await timezoneOf(created.body.id)).toBe("America/Los_Angeles");
  });

  it("hides spaces from non-members", async () => {
    const owner = await signUp("Mom");
    const stranger = await signUp("Stranger");
    const spaceId = await createFeedingSpace(owner);
    expect((await apiCall(stranger, "GET", `/spaces/${spaceId}`)).status).toBe(404);
    expect((await apiCall(stranger, "POST", `/spaces/${spaceId}/tools/list_events`, {})).status).toBe(404);
  });

  it("accepts an invitation exactly once and honours email binding", async () => {
    const owner = await signUp("Mom");
    const spaceId = await createFeedingSpace(owner);
    const invite = await apiCall<{ token: string; url: string }>(owner, "POST", `/spaces/${spaceId}/invitations`, { role: "member", displayName: "爸爸" });
    expect(invite.body.url).toContain(`/invite/${invite.body.token}`);
    expect((await request(`/invite/${invite.body.token}`)).status).toBe(200);

    const dad = await signUp("Dad");
    const accepted = await apiCall<{ spaceId: string }>(dad, "POST", `/invitations/${invite.body.token}/accept`, {});
    expect(accepted.body.spaceId).toBe(spaceId);
    const someoneElse = await signUp("Other");
    expect((await apiCall(someoneElse, "POST", `/invitations/${invite.body.token}/accept`, {})).status).toBe(404);

    const members = await apiCall<{ members: { displayName: string; role: string }[] }>(owner, "GET", `/spaces/${spaceId}`);
    expect(members.body.members).toContainEqual(expect.objectContaining({ displayName: "爸爸", role: "member" }));

    const bound = await apiCall<{ token: string }>(owner, "POST", `/spaces/${spaceId}/invitations`, { role: "viewer", email: "doctor@example.com" });
    expect((await apiCall(someoneElse, "POST", `/invitations/${bound.body.token}/accept`, {})).status).toBe(403);
  });

  it("revoked invitations cannot be used", async () => {
    const owner = await signUp("Mom");
    const spaceId = await createFeedingSpace(owner);
    const invite = await apiCall<{ id: string; token: string }>(owner, "POST", `/spaces/${spaceId}/invitations`, { role: "member" });
    expect((await apiCall(owner, "DELETE", `/spaces/${spaceId}/invitations/${invite.body.id}`)).status).toBe(200);
    const late = await signUp("Late");
    expect((await apiCall(late, "POST", `/invitations/${invite.body.token}/accept`, {})).status).toBe(404);
  });

  it("enforces who may invite and manage whom", async () => {
    const owner = await signUp("Mom");
    const spaceId = await createFeedingSpace(owner);
    const dad = await addMember(owner, spaceId, "member", "爸爸");
    const grandma = await addMember(owner, spaceId, "admin", "奶奶");
    const nanny = await addMember(owner, spaceId, "member", "阿姨");

    // Members cannot invite; nobody can invite an owner.
    expect((await apiCall(dad, "POST", `/spaces/${spaceId}/invitations`, { role: "viewer" })).status).toBe(403);
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/invitations`, { role: "owner" })).status).toBe(400);

    // Admins manage members and viewers, not other admins or the owner.
    expect((await apiCall(grandma, "PATCH", `/spaces/${spaceId}/members/${nanny.id}`, { role: "viewer" })).status).toBe(200);
    expect((await apiCall(grandma, "PATCH", `/spaces/${spaceId}/members/${nanny.id}`, { role: "admin" })).status).toBe(200);
    expect((await apiCall(grandma, "DELETE", `/spaces/${spaceId}/members/${nanny.id}`)).status).toBe(403);
    expect((await apiCall(grandma, "DELETE", `/spaces/${spaceId}/members/${owner.id}`)).status).toBe(403);
    expect((await apiCall(owner, "DELETE", `/spaces/${spaceId}/members/${nanny.id}`)).status).toBe(200);

    // The owner cannot leave without transferring ownership.
    expect((await apiCall(owner, "DELETE", `/spaces/${spaceId}/members/${owner.id}`)).status).toBe(403);
    expect((await apiCall(dad, "DELETE", `/spaces/${spaceId}/members/${dad.id}`)).status).toBe(200);
    expect((await apiCall(dad, "GET", `/spaces/${spaceId}`)).status).toBe(404);
  });

  it("transfers ownership atomically", async () => {
    const owner = await signUp("Mom");
    const spaceId = await createFeedingSpace(owner);
    const dad = await addMember(owner, spaceId, "member", "爸爸");
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/transfer`, { userId: dad.id })).status).toBe(200);
    const detail = await apiCall<{ members: { userId: string; role: string }[] }>(dad, "GET", `/spaces/${spaceId}`);
    expect(detail.body.members.filter((m) => m.role === "owner").map((m) => m.userId)).toEqual([dad.id]);
    expect(detail.body.members.find((m) => m.userId === owner.id)?.role).toBe("admin");
    expect((await apiCall(owner, "DELETE", `/spaces/${spaceId}`)).status).toBe(403);
    expect((await apiCall(dad, "DELETE", `/spaces/${spaceId}`)).status).toBe(200);
    expect((await apiCall(dad, "GET", `/spaces/${spaceId}`)).status).toBe(404);
  });

  it("rejects cross-site and non-JSON writes", async () => {
    const owner = await signUp("Mom");
    const form = await request("/api/spaces", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "type=feeding&name=x",
    });
    expect(form.status).toBe(403);
    const crossSite = await request("/api/spaces", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ type: "feeding", name: "x", displayName: "x", timezone: "UTC" }),
    });
    expect(crossSite.status).toBe(403);
    expect((await request("/api/spaces")).status).toBe(401);
  });

  it("updates settings for admins only", async () => {
    const owner = await signUp("Mom");
    const spaceId = await createFeedingSpace(owner);
    const dad = await addMember(owner, spaceId, "member", "爸爸");
    expect((await apiCall(dad, "PATCH", `/spaces/${spaceId}`, { name: "renamed" })).status).toBe(403);
    expect((await apiCall(owner, "PATCH", `/spaces/${spaceId}`, { settings: { volumeUnit: "oz" } })).status).toBe(200);
    const detail = await apiCall<{ space: { settings: { volumeUnit: string; babyName: string } } }>(owner, "GET", `/spaces/${spaceId}`);
    expect(detail.body.space.settings).toMatchObject({ volumeUnit: "oz", babyName: "小满" });
  });
});
