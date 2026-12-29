import { json, session } from "../../lib/session.js";

/** Passes the request on to the bot with who is asking. The bot decides what they may see and change. */
export async function onRequest({ request, env }) {
  const me = await session(request, env);
  if (!me) return json(401, { error: "Please sign in again." });
  const url = new URL(request.url);
  if (url.pathname === "/api/me") return json(200, { id: me.u, name: me.n, avatar: me.a });
  const method = request.method;
  if (!["GET", "PUT"].includes(method)) return json(405, { error: "Not allowed." });
  // Changes only from this site's own pages.
  if (method !== "GET" && request.headers.get("origin") !== url.origin) return json(403, { error: "Not allowed." });
  const body = method === "PUT" ? await request.text() : undefined;
  if (body && body.length > 64_000) return json(413, { error: "Too much at once." });
  try {
    const res = await env.API.fetch(`http://ancile/api${url.pathname.slice(4)}${url.search}`, {
      method,
      headers: { "x-ancile-secret": env.DASHBOARD_SECRET, "x-ancile-user": me.u, "content-type": "application/json" },
      body,
    });
    return new Response(res.body, { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return json(502, { error: "The bot can't be reached right now. Try again in a minute." });
  }
}
