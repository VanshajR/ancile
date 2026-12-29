import { cookie } from "../../lib/session.js";

export async function onRequestGet({ request, env }) {
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const redirect = new URL("/auth/callback", request.url).toString();
  const to = new URL("https://discord.com/oauth2/authorize");
  to.search = new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, response_type: "code", redirect_uri: redirect, scope: "identify", state, prompt: "none" }).toString();
  return new Response(null, { status: 302, headers: { location: to.toString(), "set-cookie": cookie("ancile_state", state, { path: "/auth", maxAge: 600 }) } });
}
