import { cookie, cookies, sign, SESSION_DAYS } from "../../lib/session.js";

const back = (why) => new Response(null, { status: 302, headers: { location: `/?signin=${encodeURIComponent(why)}`, "set-cookie": cookie("ancile_state", "", { path: "/auth", maxAge: 0 }) } });

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!code || !state || state !== cookies(request).ancile_state) return back("expired");
  const redirect = new URL("/auth/callback", request.url).toString();
  const token = await fetch("https://discord.com/api/v10/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${btoa(`${env.DISCORD_CLIENT_ID}:${env.DISCORD_CLIENT_SECRET}`)}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect }),
  });
  if (!token.ok) return back("discord");
  const { access_token } = await token.json();
  const me = await fetch("https://discord.com/api/v10/users/@me", { headers: { authorization: `Bearer ${access_token}` } });
  if (!me.ok) return back("discord");
  const u = await me.json();
  // The Discord token isn't kept: the bot knows everything else it needs.
  const value = await sign({ u: u.id, n: u.global_name || u.username, a: u.avatar ?? null, exp: Date.now() + SESSION_DAYS * 86_400_000 }, env.SESSION_KEY);
  const headers = new Headers({ location: "/" });
  headers.append("set-cookie", cookie("ancile_session", value));
  headers.append("set-cookie", cookie("ancile_state", "", { path: "/auth", maxAge: 0 }));
  return new Response(null, { status: 302, headers });
}
