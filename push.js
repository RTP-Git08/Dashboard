// Web Push for the Daily Digest web app: RFC 8291 message encryption (aes128gcm) and RFC 8292 VAPID, with WebCrypto only.
// Subscriptions live in KV "push:subs"; the site queues messages in KV "push:queue" and the engine sends them each minute.
const te = new TextEncoder();
export const b64u = b => { const u = new Uint8Array(b); let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export const ub64 = s => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); return Uint8Array.from(atob(s + "=".repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0)); };
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let k = 0; for (const x of a) { o.set(x, k); k += x.length; } return o; };
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
// encrypt one message for a subscription (p256dh and auth are the subscription's base64url keys).
// `fixed` (tests only) supplies the sender's key pair and salt so the RFC 8291 example can be reproduced.
export async function encrypt(payload, p256dh, auth, fixed) {
  const ua = ub64(p256dh), secret = ub64(auth);
  let priv, pub;
  if (fixed) {
    pub = ub64(fixed.pub);
    priv = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: fixed.priv, x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ext: true }, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  } else {
    const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    priv = kp.privateKey; pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  }
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, priv, 256));
  const ikm = await hkdf(secret, shared, cat(te.encode("WebPush: info\0"), ua, pub), 32);
  const salt = fixed ? ub64(fixed.salt) : crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(typeof payload === "string" ? te.encode(payload) : payload, new Uint8Array([2]))));
  const rs = new Uint8Array(4); new DataView(rs.buffer).setUint32(0, 4096);
  return cat(salt, rs, new Uint8Array([pub.length]), pub, ct);
}
// VAPID: a short-lived ES256 token for the push service the subscription belongs to
export async function vapid(endpoint, jwk, sub) {
  const h = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const p = b64u(te.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
  const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: jwk.d, x: jwk.x, y: jwk.y, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(h + "." + p)));
  return `vapid t=${h}.${p}.${b64u(sig)}, k=${b64u(cat(new Uint8Array([4]), ub64(jwk.x), ub64(jwk.y)))}`;
}
export async function sendOne(env, sub, msg, opts = {}) {
  const jwk = JSON.parse(env.VAPID_KEY);
  const body = await encrypt(JSON.stringify(msg), sub.keys.p256dh, sub.keys.auth);
  const r = await fetch(sub.endpoint, { method: "POST", body, headers: {
    Authorization: await vapid(sub.endpoint, jwk, "https://digest-d4j5yoxs.pages.dev"), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
    TTL: String(opts.ttl ?? 86400), Urgency: opts.urgency || "normal", ...(opts.topic ? { Topic: opts.topic } : {}) } });
  return { status: r.status, text: r.ok ? "" : (await r.text()).slice(0, 160) };
}
// send to every subscribed device (or just one endpoint); forget devices the push service says are gone
export async function pushAll(env, msg, opts = {}, log = () => { }) {
  if (!env.VAPID_KEY) { log("push: no VAPID key"); return { sent: 0, devices: 0 }; }
  let subs = []; try { subs = JSON.parse(await env.KV.get("push:subs") || "[]"); } catch (e) { }
  const targets = opts.to ? subs.filter(s => s.endpoint === opts.to) : subs;
  let sent = 0; const gone = new Set();
  for (const s of targets) {
    try {
      const r = await sendOne(env, s, msg, opts);
      if (r.status === 404 || r.status === 410) gone.add(s.endpoint);
      if (r.status >= 200 && r.status < 300) sent++; else log("push", new URL(s.endpoint).host, r.status, r.text);
    } catch (e) { log("push error", String(e && e.message || e)); }
  }
  if (gone.size) await env.KV.put("push:subs", JSON.stringify(subs.filter(s => !gone.has(s.endpoint))));
  return { sent, devices: targets.length };
}
// messages queued by the site (new questions on notice, test notifications): one KV key each, "push:q:<time>-<random>"
export async function drainQueue(env, log = () => { }) {
  const ls = await env.KV.list({ prefix: "push:q:" }); let n = 0;
  for (const k of ls.keys.slice(0, 20)) {
    const raw = await env.KV.get(k.name); await env.KV.delete(k.name); if (!raw) continue;
    let m; try { m = JSON.parse(raw); } catch (e) { continue; }
    if (m.at && Date.now() - m.at > 6 * 3600e3) { log("push skipped (stale)", m.kind || ""); continue; }
    const r = await pushAll(env, { title: String(m.title || "Daily Digest").slice(0, 120), body: String(m.body || "").slice(0, 400), url: String(m.url || "/"), tag: String(m.tag || "") }, { to: m.to, topic: m.topic, urgency: m.urgency }, log);
    log("push sent", m.kind || "", r.sent + "/" + r.devices); n++;
  }
  return n;
}
