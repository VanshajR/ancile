# Permissions

Ancile doesn't ask for Administrator. `/setup` tells you when one of these is missing.

| Permission | Used for |
|---|---|
| View Channel, Read Message History | Checking messages, finding them on request |
| Send Messages, Embed Links, Attach Files, Add Reactions | Alerts, menus, verification pictures, backup export |
| Manage Messages | Removing messages, `/purge`, taking reactions off role menus |
| Timeout, Kick, Ban Members | The commands of the same name, anti-spam, anti-raid |
| Manage Roles | Quarantine, role menus, locking channels, restoring roles |
| Manage Channels | Locking, slow mode, restoring channels |
| Manage Webhooks | Removing webhooks made in an attack |
| Create and Manage Expressions | Restoring emoji, copying, renaming and deleting them on request |
| Manage Server | Pausing invites in a raid, telling own invites from others, `/automod sync` |
| Move, Mute, Deafen Members, Connect | On request: disconnect, move, mute and deafen in voice |
| Manage Nicknames | On request: nicknames |
| Pin Messages, Manage Threads, Create Threads, Send Messages in Threads | On request: pins and threads |
| Create Invite, Create and Manage Events, Create Polls | On request: invites, events and polls |
| View Audit Log | Anti-nuke: who did what |

A bot can only give roles permissions it has itself. To restore a role that had more than these, it leaves out what it can't give and says so.

**Privileged intents:** Server Members (joins, backups of who had which role) and Message Content (automod, reports, tag to act).

**Its role** has to be above everyone it should act on. Give it no role you wouldn't trust it with.
