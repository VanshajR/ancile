import { cookie } from "../../lib/session.js";

export async function onRequestPost({ request }) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response("Not allowed", { status: 403 });
  return new Response(null, { status: 303, headers: { location: "/", "set-cookie": cookie("ancile_session", "", { maxAge: 0 }) } });
}
