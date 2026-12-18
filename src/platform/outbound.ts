import { RpcTarget } from "cloudflare:workers";

/**
 * The network for code a space's owner wrote. The Dynamic Worker itself has
 * none; the handler's ctx.fetch comes here, and the platform makes the request
 * if it goes to a host the handler declared. So what an app can reach is
 * listed, shown to its members, counted and capped.
 */

export const FETCH_LIMITS = {
  hosts: 10,
  perCall: 60,
  /** Redirects followed for one request; each hop must be a declared host too. */
  redirects: 5,
  timeoutMs: 10_000,
  requestBytes: 256 * 1024,
  responseBytes: 2 * 1024 * 1024,
} as const;

/** What ctx.fetch may send. The hosts bound where a request goes; the method adds nothing POST could not already do. */
export const FETCH_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
const READ_METHODS = new Set(["GET", "HEAD"]);

/** Names that mean a machine or network of ours, not a public site. */
const PRIVATE_SUFFIX = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|test|example|invalid|onion)$/;

/** Why a declared host is not usable, or null. An IP address never matches: its last label is not letters. */
export function hostProblem(host: string, appUrl: string): string | null {
  if (host.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host)) return "use a plain lowercase host name such as api.example.com, without https://, port, path or *";
  if (PRIVATE_SUFFIX.test(host)) return "only public hosts are allowed";
  // An app acts on its space through ctx.state, never by calling this service.
  const own = new URL(appUrl).hostname;
  if (host === own || host.endsWith(`.${own}`)) return "this service cannot be called from an app";
  return null;
}

/** Headers that describe the connection or the platform, not the request. */
const REFUSED_HEADER = /^(host|connection|content-length|transfer-encoding|upgrade|cf-.*|x-forwarded-.*|x-real-ip)$/i;

/**
 * The connections a run may send (#129). ctx.secret(name) gives the code a placeholder made with
 * this run's nonce; only Outbound swaps it for the secret, in a header, for that connection's hosts.
 */
export type OutboundSecret = { name: string; hosts: string[]; value: () => Promise<string> };
export type OutboundSecrets = { nonce: string; byName: Map<string, OutboundSecret> };

export const secretPlaceholder = (name: string, nonce: string) => `{{secret:${name}:${nonce}}}`;
const PLACEHOLDER = /\{\{secret:([a-z0-9-]+):([A-Za-z0-9_-]+)\}\}/g;
const hasPlaceholder = (text: string) => /\{\{secret:/.test(text);

export type OutboundInit = { method?: string; headers?: [string, string][]; body?: string | null };
export type OutboundReply = { status: number; headers: [string, string][]; body: string };

async function readText(response: Response, url: URL): Promise<string> {
  if (!response.body) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > FETCH_LIMITS.responseBytes) {
      await reader.cancel();
      throw new Error(`ctx.fetch: the response from ${url.hostname} is larger than ${FETCH_LIMITS.responseBytes / 1024 / 1024} MB`);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** A service may echo a request header back (in an error, say): the code gets the placeholder, never the secret. */
function scrub(reply: OutboundReply, used: Map<string, string>): OutboundReply {
  const clean = (text: string) => {
    for (const [real, placeholder] of used) if (real.length >= 4) text = text.replaceAll(real, placeholder);
    return text;
  };
  return { status: reply.status, headers: reply.headers.map(([n, v]) => [n, clean(v)]), body: clean(reply.body) };
}

/** ctx.fetch of one handler call. The code on the other side is untrusted, so every argument is checked here. */
export class Outbound extends RpcTarget {
  readonly #hosts: Set<string>;
  readonly #count: () => void;
  readonly #secrets: OutboundSecrets | null;
  readonly #ended = new AbortController();
  #requests = 0;

  /** `count` runs before every request and throws to refuse it (a daily limit). */
  constructor(hosts: string[], count: () => void, secrets: OutboundSecrets | null = null) {
    super();
    this.#hosts = new Set(hosts);
    this.#count = count;
    this.#secrets = secrets;
  }

  /**
   * The headers for one hop, placeholders swapped for secrets. A placeholder of another run, of a
   * connection this app may not use, or for a host outside its connection's hosts, refuses the request.
   */
  async #withSecrets(template: Headers, url: URL, used: Map<string, string>): Promise<Headers> {
    const headers = new Headers();
    for (const [name, value] of template) {
      if (!hasPlaceholder(value)) {
        headers.set(name, value);
        continue;
      }
      // Something that looks like a placeholder but is not one: never send a half-swapped value.
      if (hasPlaceholder(value.replace(PLACEHOLDER, ""))) throw new Error(`ctx.fetch: header ${name} holds a malformed ctx.secret placeholder`);
      let out = "";
      let last = 0;
      for (const match of value.matchAll(PLACEHOLDER)) {
        const [whole, secretName, nonce] = match as unknown as [string, string, string];
        const secret = this.#secrets?.byName.get(secretName);
        if (!secret || nonce !== this.#secrets!.nonce) throw new Error(`ctx.fetch: the ctx.secret("${secretName}") in header ${name} is not from this run; call ctx.secret again`);
        if (!secret.hosts.includes(url.hostname)) {
          throw new Error(`ctx.fetch: ctx.secret("${secretName}") is only sent to ${secret.hosts.join(", ")}, not ${url.hostname}`);
        }
        const real = await secret.value();
        used.set(real, whole);
        out += value.slice(last, match.index) + real;
        last = match.index! + whole.length;
      }
      headers.set(name, out + value.slice(last));
    }
    return headers;
  }

  get requests() {
    return this.#requests;
  }

  #allowed(address: string, base?: URL): URL {
    let url: URL;
    try {
      url = new URL(address, base);
    } catch {
      throw new Error(`ctx.fetch: "${String(address).slice(0, 200)}" is not a full URL`);
    }
    if (url.protocol !== "https:" || url.port || url.username || url.password) throw new Error("ctx.fetch: only plain https:// URLs are allowed, without port or credentials");
    if (!this.#hosts.has(url.hostname)) throw new Error(`ctx.fetch: ${url.hostname} is not in this action's hosts`);
    return url;
  }

  async fetch(address: string, init: OutboundInit): Promise<OutboundReply> {
    let url = this.#allowed(address);
    const method = String(init.method ?? "GET").toUpperCase();
    if (!(FETCH_METHODS as readonly string[]).includes(method)) throw new Error(`ctx.fetch: only ${FETCH_METHODS.join(", ")} are allowed`);
    const body = init.body ?? null;
    if (body !== null && typeof body !== "string") throw new Error("ctx.fetch: body must be a string");
    if (body !== null && READ_METHODS.has(method)) throw new Error(`ctx.fetch: a ${method} request has no body`);
    if (body !== null && new TextEncoder().encode(body).length > FETCH_LIMITS.requestBytes) throw new Error(`ctx.fetch: the body is larger than ${FETCH_LIMITS.requestBytes / 1024} KB`);
    if (hasPlaceholder(address) || (body !== null && hasPlaceholder(body))) throw new Error("ctx.fetch: ctx.secret can only be used in a request header");
    // Placeholders stay in the template; each hop swaps them anew for its own host.
    const template = new Headers({ "user-agent": "AgentSpace-App/1.0", ...Object.fromEntries((init.headers ?? []).filter(([name]) => !REFUSED_HEADER.test(name))) });
    const used = new Map<string, string>();

    const signal = AbortSignal.any([this.#ended.signal, AbortSignal.timeout(FETCH_LIMITS.timeoutMs)]);
    for (let hop = 0; ; hop++) {
      if (this.#ended.signal.aborted) throw new Error("ctx.fetch: this action has already ended");
      if (this.#requests >= FETCH_LIMITS.perCall) throw new Error(`ctx.fetch: one action may make at most ${FETCH_LIMITS.perCall} requests; split the work over several calls`);
      const headers = await this.#withSecrets(template, url, used);
      this.#count();
      this.#requests++;
      let response: Response;
      try {
        response = await fetch(url, { method, headers, body, redirect: "manual", signal });
      } catch (error) {
        throw new Error(`ctx.fetch: ${url.hostname}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!location || !READ_METHODS.has(method)) {
        const reply = { status: response.status, headers: [...response.headers], body: await readText(response, url) };
        return used.size ? scrub(reply, used) : reply;
      }
      await response.body?.cancel();
      if (hop >= FETCH_LIMITS.redirects) throw new Error(`ctx.fetch: too many redirects from ${url.hostname}`);
      const next = this.#allowed(location, url);
      // Meant for the first host only.
      if (next.hostname !== url.hostname) {
        for (const name of ["authorization", "cookie"]) template.delete(name);
        // A secret goes to the host the code addressed, never on to wherever that host points.
        for (const [name, value] of [...template]) if (hasPlaceholder(value)) template.delete(name);
      }
      url = next;
    }
  }

  close() {
    this.#ended.abort();
  }
}
