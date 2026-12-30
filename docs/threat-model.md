# What Ancile defends against

**A hacked or angry staff member.** Destructive acts are counted per person. Too many in a minute, or a steady trickle within an hour,
and they lose their roles, are timed out, and the damage is repaired. Acts done through the bot count too, so it can't be used to get around this.
Only the owner can switch anti-nuke off or raise someone's limit. The owner is never stopped: protect that account with 2FA.

**A rogue bot.** Same counting. It is kicked.

**Raids.** Judged by how the accounts look (age, picture, similar names, joining together), not only by speed, so a wave of real people isn't kicked.

**Members trying to trick the AI.** Message text is passed to the model as marked data. That alone isn't a defence, so the code assumes it will sometimes fail:
- The judge can only answer yes, no or unsure with a category. Code turns that into an action, and nothing there can kick or ban.
- The operator only takes requests from staff, can only fill in a fixed list of actions, and each one is checked against that person's own rights and rank.
- Those rights are asked from Discord again right before every step, with the staff level, so losing a role or leaving while a preview waits stops it.
- It only shows, and acts in, channels and private threads the asker can see.
- Once it has read messages, names in cases or the audit log, everything it wants to do needs a yes on a preview written by code.
- It can never hand out Administrator, or change staff levels, trusted people or which roles it may give.
- It can change the bot's other settings, with the rights the matching command needs. Only the owner can turn anti-nuke off, here and on the dashboard.

**Members trying to misuse reports.** The number of reports proves nothing. Reports are limited per hour, and those of people who are usually wrong no longer trigger anything automatic.
Reports about staff go to the owner only.

**Harmful links and files.** They are opened in a separate container that holds no token, no AI key and no database. It refuses private and
local addresses, checked on the connection itself at every hop, and has limits for time, size, depth and memory. It never runs anything,
unless you turn on `OBSCURA`: then the scripts of linked pages run in a small browser in that container, a new process for each link,
without the inspector's secret. What such a page says about itself can add a suspicion, never remove one.

**Stealing the token.** It is only in `.env`, never in logs or errors. Whoever can read that file controls the bot.

## Not covered

- Whoever runs the bot can read its database and do anything the bot can.
- What is said in voice channels.
- Attacks finished before Discord tells bots about them.
- While the bot is off, only Discord's own automod works (`/automod sync`).

Found a hole? Please open a private security advisory on GitHub instead of an issue.
