# Dashboard

A web page for Ancile's settings, staff levels and cases. Optional: everything it does can also be done with commands.

It runs on Cloudflare's free plan and reaches your bot through a Cloudflare Tunnel, so nothing on your machine is opened to
the internet:

```
browser -> Cloudflare Pages (this folder) -> private Worker (api-worker) -> Workers VPC -> your tunnel -> the bot, port 8790
```

People sign in with Discord. The dashboard only learns who they are; the bot decides, on every request, what they may see
and change, with the same Discord permissions and staff levels as the commands. The Discord sign-in token isn't kept.

## Set it up

1. In `.env`, set `DASHBOARD_SECRET` to 32 or more random characters and restart the bot. With Docker the bot then listens on
   `127.0.0.1:8790` of your machine.
2. Run `cloudflared` on that machine with a tunnel (2025.7.0 or newer).
3. Create a Workers VPC service for it, of type `http`, host `127.0.0.1`, HTTP port `8790`, on your tunnel. Put its id in
   `api-worker/wrangler.toml`, then `npx wrangler deploy` in `api-worker`.
4. In the Discord developer portal, under OAuth2, add the redirect `https://<your project>.pages.dev/auth/callback`.
5. In this folder: set your application id in `wrangler.toml`, then
   ```
   npx wrangler pages project create <your project>
   npx wrangler pages secret put DISCORD_CLIENT_SECRET
   npx wrangler pages secret put SESSION_KEY        # 32 or more random characters
   npx wrangler pages secret put DASHBOARD_SECRET   # the same as in the bot's .env
   npx wrangler pages deploy
   ```
