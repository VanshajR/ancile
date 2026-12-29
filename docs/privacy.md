# Privacy

This describes what the code does. If you run Ancile for others, you are the one responsible for their data.
Members can see the parts that apply to their server with `/privacy`.

## Kept in the database

| What | How long |
|---|---|
| Cases: who, what, why, by whom | Until erased |
| Staff notes | Until deleted |
| Text and file names of a removed message, for staff and appeals | 30 days |
| Cards for staff, with the text of the message | 90 days |
| Reports: who, about whom, the reason | 180 days |
| Last 30 texts staff judged, without names, as examples for the AI | Until replaced |
| Backups: roles, channels, emoji, which roles members had | Newest 14 scheduled, 20 made by hand, a few others |

Ordinary messages are never written to the database. The last minutes of chat are in memory, to notice spam.
Messages suspected to be sexual content about minors are never copied anywhere. Staff are pointed to them so they can report them to Discord.

The log channel on Discord also shows the text of removed messages, but only while @everyone can't read that channel.
Those posts stay until your staff delete them, also after `/case erase`.

`/case erase` deletes cases, notes, reports, cards and kept texts about a person. Backups are left alone.

## Sent elsewhere

- **AI provider**, only if one is set up and the AI is on for the server: the message, up to 8 before it, user names,
  up to 8 pictures, and what the checks found. By default only for reports and suspicious messages. With a model on your own computer it stays there.
- **When staff tag the bot**: their request and what was looked up for it (messages, names, roles, cases, audit log), limited to what that staff member can see.
- **OpenAI moderation**, only if its key is set: texts and pictures of checked messages.
- **Linked sites**: the inspector opens them, so they see your server's address. Links that look personal (password reset, confirm, unsubscribe) are never opened.
  With `OBSCURA` on, scripts on a page can still lead the browser to such a link before the inspector sees it.
- **Domain registries**: the names of unfamiliar linked sites, to learn their age.
- **GitHub**: the list of phishing sites is downloaded once a day. Nothing is sent.
