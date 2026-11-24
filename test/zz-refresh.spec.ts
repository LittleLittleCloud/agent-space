import { describe, expect, it } from "vitest";
import { BASE, request, signUp } from "./helpers";

function b64(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""); }

async function flow(resource: string | null, scope: string | null, access = "root") {
  const user = await signUp("R");
  const redirectUri = "http://127.0.0.1:4567/callback";
  const reg = await request("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "X", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) });
  const client = await reg.json<{ client_id: string }>();
  const verifier = b64(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256" });
  if (resource) q.set("resource", resource);
  if (scope) q.set("scope", scope);
  const consent = await request(`/authorize?${q}`, { headers: { cookie: user.cookie } });
  const html = await consent.text();
  console.log("consent", consent.status, html.slice(0, 200).includes("handle"));
  const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
  const bc = consent.headers.get("set-cookie")!.split(";", 1)[0];
  const ap = await request("/authorize", { method: "POST", headers: { cookie: `${user.cookie}; ${bc}`, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ handle: handle!, access, decision: "approve" }), redirect: "manual" });
  const code = new URL(ap.headers.get("location")!).searchParams.get("code")!;
  const p: Record<string, string> = { grant_type: "authorization_code", client_id: client.client_id, code, redirect_uri: redirectUri, code_verifier: verifier };
  if (resource) p.resource = resource;
  const ex = await request("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p) });
  const tok = await ex.json<any>();
  console.log("exchange", ex.status, JSON.stringify(tok).slice(0, 300));
  const rp: Record<string, string> = { grant_type: "refresh_token", client_id: client.client_id, refresh_token: tok.refresh_token };
  if (resource) rp.resource = resource;
  const rf = await request("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(rp) });
  console.log("refresh", rf.status, (await rf.text()).slice(0, 300));
}

describe("refresh", () => {
  it("a", async () => { await flow(`${BASE}/mcp`, "spaces offline_access"); });
  it("b", async () => { await flow(`${BASE}/mcp`, "spaces"); });
  it("c", async () => { await flow(null, null); });
  it("d", async () => { await flow(`${BASE}/mcp/spaces/abc`, "spaces"); });
  it("e", async () => { for (const p of ["/.well-known/oauth-protected-resource/mcp/spaces/abc", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]) { const r = await request(p); console.log(p, r.status, (await r.text()).slice(0, 1500)); } const r = await request("/mcp/spaces/abc", { method: "POST" }); console.log(r.status, r.headers.get("www-authenticate")); });
});
