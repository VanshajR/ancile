# Ancile

A moderation and security bot for Discord that you run yourself, with optional AI.

In Roman legend the ancile was a shield that fell from the sky. Rome was safe while it had it, so eleven copies
were made to keep the real one from being stolen.

> **Not released yet.** The code is complete and covered by tests against a pretend Discord. It has not run on a real server
> for any length of time. Try it on a test server first.

## What it does

**Security.** Stops people and bots that mass delete, ban or hand out dangerous permissions, then repairs the damage from a
backup. Stops waves of suspicious accounts, spam floods and hacked accounts. `/security` `/verification` `/lockdown`

**Backups.** Roles, channels, permissions, emoji and who had which role. Made twice a day and before big actions. Compare, restore
all or only what is missing, export with a passphrase. `/backup`

**Automod.** Slurs in disguised spellings, scam sites, look-alike domains, invites, dangerous files. Follows links to where they
really end, looks inside archives, reads text and QR codes in pictures, and checks several frames of GIFs and videos.
`/automod` `/rule`

**AI, if you want it.** Judges unclear messages by your own written rules. Starts in suggest mode, where staff get a card and
decide. It can never kick or ban, and threats, self-harm and anything about minors always go to people. `/ai`

**Tell it what to do.** Staff tag it: *"@Ancile time out everyone who posted that casino link in the last hour and delete the
messages"*. It shows what it would do, asks where needed, and most things have an Undo button.

**Reports and appeals.** Members right-click a message > Apps > Report message. Clear cases are removed, the rest goes to staff.
Every removal has an Appeal button, looked at by someone else. `/why` shows members their own record.

**The rest.** Role menus with buttons, lists or reactions (`/roles`), welcome messages (`/welcome`), and the usual
`/warn` `/timeout` `/untimeout` `/kick` `/ban` `/unban` `/quarantine` `/release` `/purge` `/slowmode` `/lock` `/unlock` `/case` `/note`.

Nobody can use the bot to act on someone whose rank is level with or above their own. That holds for commands, buttons and the AI.

## Run it

1. Make an application at <https://discord.com/developers/applications>. Under **Bot**, copy the token, and switch on
   **Server Members Intent** and **Message Content Intent**.
2. Invite it, with your application ID in this link:
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot+applications.commands&permissions=1101390802166`
   ([what each permission is for](docs/permissions.md))
3. In Server Settings > Roles, drag its role above everyone it should be able to act on.
4. Get the code and copy `.env.example` to `.env`. Fill in `DISCORD_TOKEN`, and `INSPECTOR_SECRET` with any 16 or more random characters.
5. Start it:
   ```
   docker compose up -d --build
   ```
6. Run `/setup` in your server. It points out weak spots and says what to do next.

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

In Docker, a model on the same computer is at `http://host.docker.internal:11434/v1` (Windows and Mac).
`AI_OPERATOR_MODEL` can be a stronger model for doing what staff ask. `npm run eval` tries your models on labelled messages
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

- `packages/core`: the rules (who may do what, what counts as an attack). No Discord, no network.
- `packages/ai`: model providers and prompts. It proposes, it never acts.
- `packages/db`: the database.
- `apps/bot`: the Discord side.
- `apps/inspector`: opens links and files.

Every action on a member goes through `moderate()`, which checks rank and rights. New features must use it too.

## Licence

[AGPL-3.0](LICENSE). You can use, change and host it. If you run a changed version for others, you must offer them its source.
