// Signed cookies for the dashboard. No server-side store: a session only says who someone is. What they may do is
// decided by the bot on every request, so a session that outlives someone's rights gives them nothing.

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return { k, sig: await crypto.subtle.sign("HMAC", k, enc.encode(data)) };
}

export const SESSION_DAYS = 7;

export async function sign(payload, key) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const { sig } = await hmac(key, body);
  return `${body}.${b64url(sig)}`;
}

/** The payload, or null when it was changed, made with another key, or is too old. */
export async function verify(token, key, now = Date.now()) {
  if (typeof token !== "string" || token.length > 2000) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  try {
    const { k } = await hmac(key, body);
    if (!(await crypto.subtle.verify("HMAC", k, fromB64url(sig), enc.encode(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    return typeof p?.exp === "number" && p.exp > now && /^\d{5,20}$/.test(p.u ?? "") ? p : null;
  } catch {
    return null;
  }
}

export function cookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

export const cookie = (name, value, o = {}) =>
  `${name}=${value}; Path=${o.path ?? "/"}; HttpOnly; Secure; SameSite=Lax; Max-Age=${o.maxAge ?? SESSION_DAYS * 86400}`;

export async function session(request, env) {
  return env.SESSION_KEY && env.SESSION_KEY.length >= 32 ? verify(cookies(request).ancile_session, env.SESSION_KEY) : null;
}

export const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
