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
| Manage Expressions | Restoring emoji |
| Manage Server | Pausing invites in a raid, telling own invites from others, `/automod sync` |
| View Audit Log | Anti-nuke: who did what |

A bot can only give roles permissions it has itself. To restore a role that had more than these, it leaves out what it can't give and says so.

**Privileged intents:** Server Members (joins, backups of who had which role) and Message Content (automod, reports, tag to act).

**Its role** has to be above everyone it should act on. Give it no role you wouldn't trust it with.
