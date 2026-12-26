# Ancile

A moderation and security bot for Discord that you run yourself.

In Roman legend the ancile was a shield that fell from the sky. Rome was safe while it had it, so eleven copies
were made to keep the real one from being stolen.

> **Early days.** The base below works. Anti-nuke, anti-raid, backups, automod, AI features, message reports and
> reaction roles are planned, not built. See [the plan](docs/PLAN.md).

## What works today

| | |
|---|---|
| Members | `/warn` `/timeout` `/untimeout` `/kick` `/ban` (permanent or temporary) `/unban` |
| Channels | `/purge` `/slowmode` `/lock` `/unlock` |
| Records | `/case view, list, reason` and `/note add, list, delete` |
| Server | `/setup` sets the log channel and points out weak permissions; `/about` |

- Nobody can act on someone whose rank is level with or above their own, or above the bot's.
- Every action is a numbered case with a reason, also written to Discord's audit log.
- Temporary bans end on time, even after a restart. A ban made by hand meanwhile is left alone.

## Run it

1. Make an application at <https://discord.com/developers/applications>. Under **Bot**, copy the token.
   No privileged intents are needed yet.
2. Invite it, with your application ID in this link:
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot+applications.commands&permissions=1099780156438`
3. In Server Settings > Roles, drag its role above everyone it should be able to act on.
4. Get the code, copy `.env.example` to `.env` and put the token in.
5. Start it, with Docker:
   ```
   docker compose up -d --build
   ```
   or with [Node.js](https://nodejs.org) 24 or newer:
   ```
   npm install
   npm start
   ```
6. Run `/setup` in your server.

Everything is kept in one SQLite file. To back it up, stop the bot and copy the `data` folder (Docker: the `ancile-data` volume).

## Work on it

```
npm test
npm run typecheck
```

TypeScript runs directly in Node, there is no build step.

- `packages/core`: the rules (who may do what). No Discord calls, no network.
- `packages/db`: the database.
- `apps/bot`: the Discord side.

Every action on a member goes through `checkMemberAction` and `runMemberAction`. New features, AI ones included, must use them too.

## Licence

[AGPL-3.0](LICENSE). You can use, change and host it. If you run a changed version for others, you must offer them its source.
