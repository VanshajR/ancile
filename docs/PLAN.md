# Ancile: plan

This is the plan the bot was built from. The README says what it does today.

**Not built, though described below:** a headless browser for script redirects, VirusTotal lookups, look-alike hashes of pictures,
steps between "act on suspicious accounts" and a lockdown in a raid, kicks and bans by AI, AI modes per category
(there is one mode per server), automod rules inside backups, a written incident report, web dashboard, shared scam list.
**Not measured:** how well the AI judges. `npm run eval` does that once a model is set up.

## 1. The idea
Three layers, each useful without the one above it:
1. **Security engine** (no AI): anti-nuke, anti-raid, backups, spam. Must react fast and work when the AI is down.
2. **AI judge**: decides on messages, pictures, links and reports that fixed rules can't settle.
3. **AI operator**: staff tag the bot, say what they want, and it does it.

Main rule: **the AI proposes, ordinary code decides whether it is allowed.** The model never holds the bot's
permissions directly. It fills in a typed action; code checks who asked, their rank, the limits, then runs and logs it.

## 2. What exists already (checked 2026-12-26)
| | Anti-nuke / raid | Backups | AI judgement | Follows links | Tag it to act | User reports |
|---|---|---|---|---|---|---|
| Wick (closed) | yes | yes | not listed | site lists only | not listed | not listed |
| Modcord (GPL-3.0) | no | no | yes, text + images | no | no | no (has appeals) |
| LLMod | no | no | yes, warnings only | no | no | no |

"No / not listed" = not on their feature page or README. Other bots may exist; this was a short search.
The gap is the combination, plus the operator and the rule backtest (section 5).

## 3. Security engine
**Anti-nuke**
- Watches the audit log live: channel/role/webhook/emoji deletes and creates, bans, kicks, prunes, bot adds,
  dangerous permission grants, vanity and server setting changes.
- Limits per person per time window, set by trust level (owner, trusted admin, admin, mod, bot).
- Over the limit: quarantine (roles saved, then removed), rogue bots kicked, their webhooks deleted, owner alerted,
  damage restored from the last backup.
- One dangerous act (giving Administrator to @everyone or to a new account) trips it at once, no counting.

**Anti-raid**
- Join rate, account age, default avatar, similar names, similar join times, same first message.
- Steps up: slow mode > verification for new joins > pause invites (Discord allows up to 24 h at a time) > lockdown.
- Join gate and verification: button or captcha.

**Heat**: every message adds heat (repeats, mentions, links, attachments, emoji, caps), which cools over time. Timeouts get
longer for repeat offenders. Hacked-account pattern (same picture or link across channels) handled as its own case.

**Backups**: roles, channels, permissions, settings, emoji, automod rules, bot config, and which roles each member had.
Scheduled and before any large action. Diff view ("what changed since Monday"), restore all or only one part. Encrypted export.

**Hard limits of Discord, to state in the README**
- Audit events arrive after the act: a nuke is cut short and repaired, not prevented.
- The bot can't act on the server owner, or on anyone whose top role is above its own.
- Deleted channels come back with new ids and without their messages.
- Only Discord's native automod can stop a message before it is posted; everything else deletes just after.
  So we sync what fits into native rules (6 keyword rules per server) and handle the rest ourselves.

## 4. Automod pipeline
Cheapest check first; most messages should never reach a paid model.
1. **Rules**: words with look-alike/leet/spacing handling, invites, scam domains, heat.
2. **Lookups**: known-verdict cache for links, files and pictures (hash and look-alike hash).
3. **Classifier**: local NSFW model, OCR, and optionally OpenAI's moderation endpoint (free; text and images).
4. **Small LLM**: this server's written rules + a few messages of context.
5. **Stronger LLM**: only for unclear cases and reports.
6. **Staff**: whatever is still unclear.

**GIFs and video**: sample several frames, not just the first. Resolve Tenor/Giphy pages to the real file.
**Pictures**: OCR (scam screenshots), QR codes decoded and sent to the link checker.
**Attachments**: real type from file bytes, not the name; executables, scripts and disguised extensions; look inside archives
with size and depth caps; hash lookup on VirusTotal if a key is set (hash only, never upload members' files).

**Links, followed to the end**
- Shorteners, HTTP redirects, meta refresh; optional headless browser for script redirects.
- Final page checked for: blocklists, domain age, look-alike names, fake Discord/Steam logins, download triggers, content by AI.
- Runs in a separate locked-down container: no access to the local network or bot token, IPs re-checked at every hop,
  caps on time, size and hops, no cookies.
- Never opens links that look one-time or personal (reset, confirm, unsubscribe, tokens): a visit could trigger them.
- Limit: a scam site can show a checker a clean page. Unreachable or suspicious = "unknown", never "safe".
- Edited messages and changed embeds are checked again.

## 5. AI features
**Modes, per category**: Off / Suggest (staff get a card) / Auto. New servers start in Suggest.
AI alone may delete and time out (24 h max by default). Kick and ban need a human unless the server turns that on.

**Rules in plain words + backtest.** Staff write "no spoilers outside #spoilers, mild swearing is fine". The bot turns it into a rule,
runs it over recent messages and shows what it would have removed BEFORE it goes live. (Example: blocking `*t.co*`
also blocks every site whose name ends in "t.co". A backtest shows that immediately.)

**Tag the bot**
- "time out everyone who posted that casino link in the last hour and delete the messages"
- "make a read-only events channel only Members can see"
- "who changed the Moderator role this week? put it back"
- "set up reaction roles for these five games in #roles"

How each request runs:
1. Only the staff member's own message is an instruction. Quoted messages, names, pages and files are data.
2. The model picks from a fixed list of typed actions. No free-form API calls, no code.
3. Code checks: asker's own Discord permissions, rank over each target, the bot's rank, server limits.
4. Reads and small reversible acts run at once. Bans, deletes, permission changes, or more than 5 targets show an exact preview
   (names and counts) with Confirm / Cancel, only for the asker.
5. Logged with the original sentence; Undo where Discord allows it (deleted messages and channel history can't come back).
Never available by chat: granting Administrator, turning off anti-nuke, changing trust levels, showing secrets.
Anti-nuke counts bot actions against the person who asked, so a hacked mod account can't use the bot to nuke.

**Report a message** (right-click > Apps > Report, or a command)
- Optional reason. The AI reads the message, its context, pictures and links, against the server's rules.
- Clear breach: deleted, reporter told. Unclear or serious: staff card with evidence and buttons. Looks fine: closed, listed for staff.
- Number of reports is not proof (stops brigading). Rate limits; false-report history lowers priority.
- Reporter hidden from the reported person. Reports about staff go to the owner only and are never auto-closed.
- Threats, self-harm and anything involving minors always go to people.

**Also**: "why was this removed?" with rule and evidence; appeals by button, reviewed by a different staff member; staff corrections kept as
examples for that server; incident write-up after a raid; weekly digest with overturn rate.

**When the AI is down, over budget or unsure**: rules keep working, the message stays, staff get a card. Daily spend cap per server.

## 6. Reaction roles and basics
Buttons, menus and classic reactions; pick-one groups, max picks, required role, temporary roles. Refuses roles with staff permissions.
Moderation commands, cases, notes, warnings, logs, welcome. Not planned: economy, levels, music.

## 7. Build
- TypeScript, discord.js, SQLite (one file, no database server), Docker Compose.
- Two containers: `bot`, and `inspector` (opens links and files, holds no secrets). Low-memory option without the inspector.
- AI providers: any OpenAI-compatible URL (OpenAI, OpenRouter, Groq, Ollama, LM Studio, vLLM) + Anthropic. Separate model
  settings for judge and operator. No key = everything in section 3, and the fixed rules, still work.
- Local judge candidate: gpt-oss-safeguard 20B (Apache 2.0, runs in Ollama, made to follow a written policy; text only).
  Quality on Discord chat not tested by us.
- `/setup` in Discord: scans the server, points out weak permissions, proposes settings. No web dashboard in v1.
- Asks for listed permissions, not Administrator.

```
packages/core       rules, heat, limits, action checks (no Discord, no network; heavily tested)
packages/ai         providers, prompts, schemas, budget
packages/db         schema, migrations
apps/bot            Discord side
apps/inspector      links, files, media
evals/              labelled test messages, prompt-injection attacks
docs/               self-hosting, permissions, privacy, threat model
```

## 8. Privacy
- README and `/privacy` say what is stored and which AI provider gets message text.
- Normal messages aren't stored; a short in-memory window only. Evidence for cases expires (30 days default). `/forget-me`.
- No training on messages.
- Suspected child abuse material: removed, never copied to evidence, staff pointed to Discord's report. Legal advice before a public instance.
- Discord: from 10,000 users, message content access needs Discord's review, repeated each year.
- To do before any public instance: read the Discord Developer Policy in full.

## 9. Order of work
1. **Base**: repo, config, database, logs, cases, mod commands, action checks, `/setup`. Done when: rank and permission tests pass.
2. **Security**: anti-nuke, anti-raid, heat, backups. Done when: a scripted nuke and raid on a test server are stopped and restored.
3. **Automod + inspector**: words, links, files, GIFs, native sync. Done when: the attack set (redirects to local IPs, archive bombs) is contained.
4. **AI judge + reports**: modes, backtest, report flow, appeals. Done when: measured on labelled messages; Suggest only until then.
5. **Operator**: tag to act, preview, undo. Done when: the injection set causes no unapproved action.
6. **Reaction roles, docs, first public release**.
7. Later: public hosted instance, web dashboard, shared scam list between servers (opt-in).
