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

export async function createAppSpace(owner: TestUser, name = "Lunch", displayName = "Owner") {
  const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { type: "app", name, displayName, timezone: "Asia/Shanghai", locale: "en" });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}

export async function createLedgerSpace(owner: TestUser, options: { locale?: "zh-CN" | "en"; displayName?: string; settings?: Record<string, unknown> } = {}) {
  const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", {
    type: "ledger",
    name: "家庭账本",
    displayName: options.displayName ?? "妈妈",
    timezone: "Asia/Shanghai",
    locale: options.locale ?? "zh-CN",
    settings: options.settings ?? {},
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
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

export const REDIRECT_URI = "http://127.0.0.1:4567/callback";

export async function registerClient(clientName = "Test Agent") {
  const registered = await request("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: clientName, redirect_uris: [REDIRECT_URI], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
  });
  expect(registered.status).toBe(201);
  return (await registered.json<{ client_id: string }>()).client_id;
}

/** GET /authorize for a fresh PKCE request; returns the raw response plus what the rest of the flow needs. */
export async function startAuthorization(user: TestUser, clientId: string, resource = `${BASE}/mcp`) {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
    scope: "spaces offline_access",
  });
  const consent = await request(`/authorize?${query}`, { headers: { cookie: user.cookie }, redirect: "manual" });
  return { consent, verifier };
}

/** Consent page → approve; returns the authorization code (not yet exchanged). */
export async function approveConsent(user: TestUser, consent: Response, access: string) {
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
  return new URL(approved.headers.get("location")!).searchParams.get("code")!;
}

export type TokenSet = { access_token: string; refresh_token: string; clientId: string };

/** Full OAuth 2.1 + PKCE flow through the consent page. `access` = "root" or a space id. */
export async function connectAgentTokens(user: TestUser, access: string, clientName = "Test Agent", resource = `${BASE}/mcp`): Promise<TokenSet> {
  const clientId = await registerClient(clientName);
  const { consent, verifier } = await startAuthorization(user, clientId, resource);
  const code = await approveConsent(user, consent, access);
  const exchanged = await request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: REDIRECT_URI, code_verifier: verifier, resource }),
  });
  expect(exchanged.status, await exchanged.clone().text()).toBe(200);
  return { ...(await exchanged.json<{ access_token: string; refresh_token: string }>()), clientId };
}

export async function connectAgent(user: TestUser, access: string, clientName = "Test Agent") {
  return (await connectAgentTokens(user, access, clientName)).access_token;
}

/** refresh_token grant; `resource` omitted when undefined. */
export async function refreshTokens(tokens: TokenSet, resource?: string) {
  const body = new URLSearchParams({ grant_type: "refresh_token", client_id: tokens.clientId, refresh_token: tokens.refresh_token });
  if (resource) body.set("resource", resource);
  return request("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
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

export const runTool = (user: TestUser, spaceId: string, name: string, input: unknown = {}) => apiCall<any>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });

/** An app space (Asia/Shanghai, English) with this actions.js live. */
export async function appWith(code: string) {
  const owner = await signUp("Owner");
  const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { type: "app", name: "Lunch", displayName: "Owner", timezone: "Asia/Shanghai", locale: "en" });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const published = await runTool(owner, created.body.id, "write_app_file", { path: "actions.js", content: code });
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return { owner, spaceId: created.body.id };
}
