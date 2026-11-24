import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { expect } from "vitest";

import worker from "../src/index";
import type { Env } from "../src/env";

export const appEnv = env as unknown as Env;
export const BASE = "http://localhost:8787";

export async function request(path: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`${BASE}${path}`, init), appEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export type TestUser = { cookie: string; id: string; email: string };

export async function signUp(name = "Tester"): Promise<TestUser> {
  const email = `${name.toLowerCase().replace(/\W/g, "")}-${crypto.randomUUID()}@example.com`;
  const response = await request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, email, password: "correct-horse-battery-staple" }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const body = await response.json<{ user: { id: string } }>();
  return { cookie: response.headers.get("set-cookie")!.split(";", 1)[0]!, id: body.user.id, email };
}

export async function apiCall<T = Record<string, unknown>>(user: TestUser, method: string, path: string, body?: unknown) {
  const response = await request(`/api${path}`, {
    method,
    headers: { cookie: user.cookie, ...(method === "GET" ? {} : { "content-type": "application/json" }) },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  return { status: response.status, body: (await response.json()) as T };
}

export async function createFeedingSpace(owner: TestUser, name = "小满的喂养记录", displayName = "妈妈") {
  const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", {
    type: "feeding",
    name,
    displayName,
    timezone: "Asia/Shanghai",
    locale: "zh-CN",
    settings: { babyName: "小满", volumeUnit: "ml" },
  });
  expect(created.status).toBe(201);
  return created.body.id;
}

/** Invite + accept; returns the new member. */
export async function addMember(owner: TestUser, spaceId: string, role: "viewer" | "member" | "admin", displayName: string) {
  const invited = await apiCall<{ token: string }>(owner, "POST", `/spaces/${spaceId}/invitations`, { role, displayName });
  expect(invited.status).toBe(201);
  const user = await signUp(displayName);
  const accepted = await apiCall(user, "POST", `/invitations/${invited.body.token}/accept`, {});
  expect(accepted.status).toBe(200);
  return user;
}

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export type AgentTokens = { clientId: string; access_token: string; refresh_token: string };

const AGENT_REDIRECT_URI = "http://127.0.0.1:4567/callback";

export async function registerClient(clientName = "Test Agent") {
  const registered = await request("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: clientName, redirect_uris: [AGENT_REDIRECT_URI], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
  });
  expect(registered.status).toBe(201);
  return (await registered.json<{ client_id: string }>()).client_id;
}

/** Full OAuth 2.1 + PKCE flow through the consent page. `access` = "root" or a space id. */
export async function connectAgent(user: TestUser, access: string, clientName = "Test Agent") {
  return (await authorizeAgent(user, access, await registerClient(clientName))).access_token;
}

/** Consent + code exchange for an already registered client; returns both tokens. */
export async function authorizeAgent(user: TestUser, access: string, clientId: string): Promise<AgentTokens> {
  const redirectUri = AGENT_REDIRECT_URI;
  const client = { client_id: clientId };
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
    scope: "spaces offline_access",
  });
  const consent = await request(`/authorize?${query}`, { headers: { cookie: user.cookie } });
  expect(consent.status, await consent.clone().text()).toBe(200);
  const html = await consent.text();
  const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
  expect(handle).toBeTruthy();
  const bindingCookie = consent.headers.get("set-cookie")!.split(";", 1)[0];
  const approved = await request("/authorize", {
    method: "POST",
    headers: { cookie: `${user.cookie}; ${bindingCookie}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ handle: handle!, access, decision: "approve" }),
    redirect: "manual",
  });
  expect(approved.status, await approved.clone().text()).toBe(302);
  const code = new URL(approved.headers.get("location")!).searchParams.get("code")!;
  const exchanged = await request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: client.client_id, code, redirect_uri: redirectUri, code_verifier: verifier, resource: `${BASE}/mcp` }),
  });
  expect(exchanged.status, await exchanged.clone().text()).toBe(200);
  const tokens = await exchanged.json<{ access_token: string; refresh_token: string }>();
  expect(tokens.refresh_token).toBeTruthy();
  return { clientId, ...tokens };
}

/** What an agent does when its access token expires. */
export async function refreshAgent(clientId: string, refreshToken: string) {
  return request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, resource: `${BASE}/mcp` }),
  });
}

export async function rpc(token: string, path: string, method: string, params: Record<string, unknown> = {}) {
  return request(path, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
  });
}

/** tools/call → parsed JSON payload, with isError. */
export async function callTool(token: string, path: string, name: string, args: Record<string, unknown> = {}) {
  const response = await rpc(token, path, "tools/call", { name, arguments: args });
  expect(response.status, await response.clone().text()).toBe(200);
  const body = await response.json<{ result?: { content: { text: string }[]; isError?: boolean }; error?: { message: string } }>();
  if (!body.result) throw new Error(`JSON-RPC error: ${body.error?.message}`);
  return { isError: body.result.isError ?? false, value: JSON.parse(body.result.content[0]!.text) as Record<string, any> };
}

export async function listTools(token: string, path: string) {
  const response = await rpc(token, path, "tools/list");
  expect(response.status, await response.clone().text()).toBe(200);
  const body = await response.json<{ result: { tools: { name: string; annotations?: Record<string, boolean> }[] } }>();
  return body.result.tools;
}
