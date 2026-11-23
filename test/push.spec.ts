import { describe, expect, it } from "vitest";

import { base64UrlDecode, base64UrlEncode } from "../src/lib/crypto";
import { dispatchNotification, sweepOutbox } from "../src/push/notify";
import { encryptPayload, vapidAuthorization, type PushTarget, type VapidKeys } from "../src/push/webpush";
import { addMember, apiCall, appEnv, createFeedingSpace, signUp } from "./helpers";

async function importP256(publicKey: string, privateKey: string, usage: "ECDH" | "ECDSA") {
  const pub = base64UrlDecode(publicKey);
  const jwk = { kty: "EC", crv: "P-256", x: base64UrlEncode(pub.slice(1, 33)), y: base64UrlEncode(pub.slice(33)), d: privateKey, ext: true };
  const algorithm = { name: usage, namedCurve: "P-256" };
  return {
    privateKey: await crypto.subtle.importKey("jwk", jwk, algorithm, true, usage === "ECDH" ? ["deriveBits"] : ["sign"]),
    publicKey: await crypto.subtle.importKey("raw", pub, algorithm, true, usage === "ECDH" ? [] : ["verify"]),
  } as CryptoKeyPair;
}

async function generateVapid(): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return {
    publicKey: base64UrlEncode(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer)),
    privateKey: jwk.d!,
    subject: "mailto:test@example.com",
  };
}

describe("Web Push", () => {
  it("matches the RFC 8291 Appendix A test vector", async () => {
    const senderKeys = await importP256(
      "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
      "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
      "ECDH",
    );
    const body = await encryptPayload(
      { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      new TextEncoder().encode("When I grow up, I want to be a watermelon"),
      { salt: base64UrlDecode("DGv6ra1nlYgDCS1FRnbzlw"), senderKeys },
    );
    expect(base64UrlEncode(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("signs a VAPID JWT for the push service origin", async () => {
    const keys = await generateVapid();
    const header = await vapidAuthorization("https://push.example.net/send/abc", keys, Date.UTC(2026, 0, 1));
    const [, token, k] = header.match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(k).toBe(keys.publicKey);
    const [h, c, s] = token!.split(".");
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(c!)));
    expect(claims).toEqual({ aud: "https://push.example.net", exp: Date.UTC(2026, 0, 1) / 1000 + 12 * 3600, sub: "mailto:test@example.com" });
    const verifier = await crypto.subtle.importKey("raw", base64UrlDecode(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifier, base64UrlDecode(s!), new TextEncoder().encode(`${h}.${c}`));
    expect(valid).toBe(true);
  });

  it("notifies other members, honours preferences and prunes dead subscriptions", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const grandma = await addMember(mom, spaceId, "member", "奶奶");
    const nanny = await addMember(mom, spaceId, "member", "阿姨");

    const subscribe = (user: typeof mom, n: number) =>
      apiCall(user, "POST", "/push/subscriptions", {
        endpoint: `https://push.example.net/${user.id}/${n}`,
        keys: { p256dh: "B".padEnd(87, "A"), auth: "A".repeat(22) },
      });
    for (const u of [mom, dad, grandma, nanny]) expect((await subscribe(u, 1)).status).toBe(201);
    await subscribe(dad, 2);

    expect((await apiCall(grandma, "PUT", `/spaces/${spaceId}/notifications`, { enabled: false, quietStart: null, quietEnd: null })).status).toBe(200);
    // Quiet all day except one minute that cannot be now: start = now + 1 min, end = now.
    const now = new Date();
    const minute = (Number(now.toLocaleString("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", hourCycle: "h23" })) * 60 +
      Number(now.toLocaleString("en-GB", { timeZone: "Asia/Shanghai", minute: "2-digit" }))) % 1440;
    await apiCall(nanny, "PUT", `/spaces/${spaceId}/notifications`, { enabled: true, quietStart: (minute + 1439) % 1440, quietEnd: (minute + 2) % 1440 });

    // Insert the activity directly so no queue message races this test.
    await appEnv.DB.batch([
      appEnv.DB.prepare("UPDATE space SET seq = seq + 1 WHERE id = ?").bind(spaceId),
      appEnv.DB.prepare(
        "INSERT INTO activity (space_id, seq, actor_user_id, via, tool, entity_type, entity_id, action, summary, notify, at) VALUES (?, (SELECT seq FROM space WHERE id = ?), ?, 'Claude', 'log_feed', 'feeding_event', 'e1', 'create', '妈妈 记录喂奶', 1, ?)",
      ).bind(spaceId, spaceId, mom.id, Date.now() - 120_000),
    ]);
    const seq = (await appEnv.DB.prepare("SELECT seq FROM space WHERE id = ?").bind(spaceId).first<{ seq: number }>())!.seq;

    const keys = await generateVapid();
    const sent: { target: PushTarget; payload: any }[] = [];
    const env = { ...appEnv, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey };
    const sender = async (target: PushTarget, payload: unknown) => {
      sent.push({ target, payload });
      return target.endpoint.endsWith("/2") ? ("gone" as const) : ("sent" as const);
    };
    expect(await dispatchNotification(env, { spaceId, seq }, sender)).toEqual({ sent: 1 });
    expect(sent.map((s) => s.target.endpoint).sort()).toEqual([`https://push.example.net/${dad.id}/1`, `https://push.example.net/${dad.id}/2`]);
    expect(sent[0]!.payload).toEqual({ title: "小满的喂养记录", body: "妈妈 记录喂奶", url: `/spaces/${spaceId}`, tag: `space-${spaceId}` });

    const remaining = await appEnv.DB.prepare("SELECT endpoint FROM push_subscription WHERE user_id = ?").bind(dad.id).all<{ endpoint: string }>();
    expect(remaining.results.map((r) => r.endpoint)).toEqual([`https://push.example.net/${dad.id}/1`]);

    // Redelivery is a no-op; the sweep no longer sees it.
    expect(await dispatchNotification(env, { spaceId, seq }, sender)).toEqual({ sent: 0 });
    expect(sent).toHaveLength(2);
    const stuck = await appEnv.DB.prepare("SELECT COUNT(*) AS n FROM activity WHERE space_id = ? AND notified_at IS NULL").bind(spaceId).first<{ n: number }>();
    expect(stuck!.n).toBe(0);
  });

  it("sweeps undelivered activity back onto the queue", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await appEnv.DB.batch([
      appEnv.DB.prepare("UPDATE space SET seq = seq + 1 WHERE id = ?").bind(spaceId),
      appEnv.DB.prepare(
        "INSERT INTO activity (space_id, seq, actor_user_id, via, tool, entity_type, entity_id, action, summary, notify, at) VALUES (?, 1, ?, 'Web', 'log_feed', 'feeding_event', 'e1', 'create', 's', 1, ?)",
      ).bind(spaceId, mom.id, Date.now() - 5 * 60_000),
    ]);
    const { requeued } = await sweepOutbox(appEnv);
    expect(requeued).toBeGreaterThanOrEqual(1);
  });
});
