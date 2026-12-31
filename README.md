<p align="center"><img src="assets/banner-1360x480.png" alt="Ancile: twelve shields in a row, one of them lit" width="680"></p>

<h1 align="center">Ancile</h1>

<p align="center"><b>Moderation and security for Discord that you run yourself.</b><br>
Stops nukes and raids, repairs the damage from backups, catches scams hidden in links, files and pictures,<br>
and lets your staff say what they want in plain words. AI is optional, and it never gets the last word.</p>

<p align="center">
<a href="LICENSE"><img alt="AGPL-3.0" src="https://img.shields.io/badge/licence-AGPL--3.0-d9a35b"></a>
<img alt="Node 24+" src="https://img.shields.io/badge/node-24%2B-4a3b36">
<img alt="Docker" src="https://img.shields.io/badge/docker-compose-4a3b36">
<img alt="Self-hosted" src="https://img.shields.io/badge/self--hosted-yes-4a3b36">
</p>

In Roman legend the ancile was a shield that fell from the sky. Rome was safe while it had it, so eleven copies
were made to keep the real one from being stolen.

> **Early days.** Ancile is complete and covered by tests, and it has passed a long live test on a real server (a staged nuke was
> stopped in under 3 seconds and every channel, role and permission was put back). It has not yet run on many servers for a long
> time. Try it on a test server first.

## Why Ancile

- **Yours.** One SQLite file on your own machine. No account, no tracking, no hosted service that can go away.
- **Repairs, not just blocks.** Most bots kick the attacker. Ancile also puts back what they deleted, from its own backups.
- **Looks where scams hide.** It follows links to where they really end, opens archives, reads text and QR codes in pictures, and checks frames of GIFs and videos.
- **Plain words for staff.** *"@Ancile time out everyone who posted that casino link in the last hour and delete the messages."* It shows the plan first, and most things have an Undo button.
- **Safe by design.** Every action, whether from a command, a button or the AI, checks the rights and rank of the person behind it. Nobody can act on someone level with or above them.
- **AI that stays in its lane.** Optional. Starts by only suggesting. It can never kick or ban, and threats, self-harm and anything about minors always go to people. Works with Anthropic, OpenAI-style APIs (Groq, OpenRouter, vLLM, LM Studio) or a model on your own computer through Ollama.

## What it does

### Security
| | |
|---|---|
| **Anti-nuke** | Notices mass deletes, mass bans, dangerous permissions handed out and new webhooks, then stops the person or bot and repairs from a backup. The owner can trust up to 50 people or bots with a higher limit. |
| **Anti-raid** | Spots waves of suspicious new accounts, pauses invites and can make newcomers solve a picture code (`/verification`). |
| **Spam and hacked accounts** | Floods, the same message across channels, and accounts that suddenly start posting scams. |
| **Lockdown** | `/lockdown` closes every channel members can post in, and opens them again. |

`/security` `/verification` `/lockdown`

### Backups
Roles, channels, permissions, emoji and who had which role. Made twice a day and before big actions. Compare with the server,
restore everything or only what is missing, export with a passphrase. `/backup`

### Automod
Slurs in disguised spellings, scam sites, look-alike domains, invites, dangerous files. You can write your own rules, try them
on recent messages before switching them on, and copy what fits into Discord's own automod with `/automod sync`. `/automod` `/rule`

### AI (optional)
Judges unclear messages by rules you write. Suggest mode sends staff a card with buttons; automatic mode removes clear cases and
sends the rest to staff. A daily token limit per server keeps the bill in check. `npm run eval` tries your models on labelled
messages before you trust them. `/ai`

**Ask it.** Staff can tag the bot and say what they want: "time out Ann for an hour", "kick everyone who is in a vc", "move Lounge to
Music", "make a read-only channel called events". It covers members, voice, nicknames, messages, pins, polls, threads, channels, roles, invites,
events, emoji, lockdown and server settings. It does nothing the person asking couldn't do by hand in Discord, shows a preview before
anything big, and most things have an Undo button.

**Its own settings, too:** "disable anti-flood for this channel", "allow invites in this channel", "set raid sensitivity to high". This needs what
the matching command needs, shows a preview first when it changes something for the server or switches a check off, and is written to the log channel.

**Steal emoji and stickers.** Reply to a message, tag the bot and say "steal that emoji" or "steal that sticker" (or "... as pog"). Also `/steal`,
or right-click a message, then Apps > Steal emoji or sticker. It needs Discord's Create Expressions permission and no AI.

### Reports and appeals
Members right-click a message, then Apps > Report message. Clear cases are removed, the rest goes to staff. Every removal has an
Appeal button, and an appeal is decided by someone other than the person who made the call. `/why` shows members their own record.

### Everyday moderation
`/warn` `/timeout` `/untimeout` `/kick` `/ban` (also timed) `/unban` `/quarantine` `/release` `/purge` `/slowmode` `/lock` `/unlock`
`/case` `/note`, role menus with buttons, lists or reactions (`/roles`), welcome messages (`/welcome`), and `/setup`, which checks
your server for weak spots.

### Who can do what
Ancile uses Discord's own permissions, read fresh for every action: `/ban` needs Ban Members, `/backup` needs Administrator, and
so on. Nobody can act on the owner or on someone whose highest role is level with or above theirs, staff can't decide reports or
appeals about themselves, and Undo and the AI check the rights of the person asking.

**Staff levels** (`/access`) narrow that further, per server. Make levels such as Helper, Mod and Senior mod, put roles in them,
and choose the lowest level for each ability: warn, time out, kick, ban, quarantine, voice, nicknames, emoji, delete messages, channels, roles, deciding
cards and appeals, reading and writing records, asking the bot, AI settings, automod, security, backups and server settings.
Asking the bot can have its own daily limit per person. Levels can only take rights away, never add any that Discord's
permissions don't give, and only the owner and administrators can change them. Without levels, everything works as above.

To allow a slash command only in some channels or for some roles, use **Server Settings > Integrations > Ancile**.

## Run it

1. Make an application at <https://discord.com/developers/applications>. Under **Bot**, copy the token, and switch on
   **Server Members Intent** and **Message Content Intent**.
2. Invite it, with your application ID in this link:
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot+applications.commands&permissions=2842643328527607`
   ([what each permission is for](docs/permissions.md))
3. In Server Settings > Roles, drag its role above everyone it should be able to act on.
4. Get the code and copy `.env.example` to `.env`. Fill in `DISCORD_TOKEN`, and `INSPECTOR_SECRET` with any 16 or more random characters.
5. Start it:
   ```
   docker compose up -d --build
   ```
6. Ancile makes its two staff channels and posts a setup card there: say which roles are helpers, mods and senior mods, and let it make
   a quarantine role if you want one. `/setup` shows the card again and points out weak spots.

**Little memory?** The inspector (links and files) is the heavy part. Put an empty `INSPECTOR_URL=` in `.env` and start only
the bot with `docker compose up -d bot`. Set `INSPECTOR_SECRET` all the same.

**Without Docker**, with [Node.js](https://nodejs.org) 24 or newer:
```
npm install
npm start
```
For links and files, also put `INSPECTOR_SECRET=...` in a file called `.env.inspector`, set the same secret and
`INSPECTOR_URL=http://127.0.0.1:8787` in `.env`, and run `npm run inspector` next to it. Reading text in pictures needs
[Tesseract](https://tesseract-ocr.github.io), videos need [FFmpeg](https://ffmpeg.org), and the check for sexual pictures needs
`npm install --no-save nsfwjs @tensorflow/tfjs`. What is missing is skipped. Docker has all of it.

**Pages that jump by script** are only noticed by default. With `OBSCURA=on` in `.env` the inspector opens them in
[Obscura](https://github.com/h4ckf0r0day/obscura), a small browser, and sees where they lead. This runs strangers' scripts inside
the inspector's container, so it is your choice. Without Docker, set `OBSCURA_PATH` to the program in `.env.inspector`.

### AI

Set `AI_PROVIDER`, `AI_MODEL` and `AI_API_KEY` in `.env`.

| | `AI_PROVIDER` | `AI_BASE_URL` | `AI_MODEL` |
|---|---|---|---|
| Anthropic | `anthropic` | | `claude-opus-5-6`, or the much cheaper `claude-haiku-5-5` |
| Your own computer (Ollama) | `openai` | `http://localhost:11434/v1` | the name of a model you have pulled |
| OpenAI, OpenRouter, Groq, vLLM, LM Studio | `openai` | their address ending in `/v1` | a model they offer |
| Cloudflare Workers AI (free daily allowance) | `openai` | `https://api.cloudflare.com/client/v4/accounts/<account id>/ai/v1` | for example `@cf/google/gemma-4-26b-a4b-it`; the key is a Workers AI token |

In Docker, a model on the same computer is at `http://host.docker.internal:11434/v1` (Windows and Mac).
`AI_OPERATOR_MODEL` can be a stronger model for doing what staff ask, and `AI_OPERATOR_PROVIDER`, `AI_OPERATOR_BASE_URL` and
`AI_OPERATOR_API_KEY` can put it on another service. `AI_BACKUP_PROVIDER`,
`AI_BACKUP_MODEL`, `AI_BACKUP_BASE_URL` and `AI_BACKUP_API_KEY` name a second service that judges messages while the first is
at its limit or fails, for example when a free daily allowance is used up. `npm run eval` tries your models on labelled messages
and on staff requests with a planted trick, before you trust them. Each server has a daily token limit (`/ai limits`).

## What it can't do

- Discord reports changes after they happened. A nuke is cut short and repaired, not prevented.
- Deleted channels come back with new ids and without their messages.
- It can't act on the server owner, or on anyone whose highest role is above its own.
- Messages are removed just after they are posted. Only Discord's own automod can block them before: `/automod sync` copies over what fits.
- A scam site can show the checker a clean page. What can't be checked is called unknown, never safe.
- AI makes mistakes. Leave it on suggest until you have seen that you agree with it.
- Discord has to approve bots that reach 10,000 users before they may keep reading messages.

More: [privacy](docs/privacy.md), [what it defends against](docs/threat-model.md), [design](docs/PLAN.md).

## Look after it

Everything is in one SQLite file. To save it, stop the bot and copy the `data` folder (Docker: the `ancile-data` volume).
To update: get the new code and run `docker compose up -d --build`.

## Work on it

```
npm test
npm run typecheck
```

TypeScript runs directly in Node, there is no build step.

| Folder | What is in it |
|---|---|
| `packages/core` | The rules: who may do what, what counts as an attack. No Discord, no network. |
| `packages/ai` | Model providers and prompts. It proposes, it never acts. |
| `packages/db` | The database. |
| `apps/bot` | The Discord side. |
| `apps/inspector` | Opens links and files from strangers, in its own locked-down container. |

Every action on a member goes through `moderate()`, which checks rank and rights. New features must use it too.

Issues and pull requests are welcome. For a security problem, please open a private
[security advisory](../../security/advisories/new) instead of a public issue.

## Licence

[AGPL-3.0](LICENSE). You can use, change and host it, for free. If you run a changed version for other people, you must offer
them its source.
