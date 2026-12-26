import { checkChannelAction } from "@ancile/core";
import type { Guild, GuildBasedChannel, NewsChannel, PermissionOverwriteOptions, TextChannel } from "discord.js";
import type { Bot } from "./context.ts";
import { factsOf, refused } from "./discord.ts";

const LOCKED = ["SendMessages", "SendMessagesInThreads"] as const;
type Lockable = TextChannel | NewsChannel;

export const canLock = (c: GuildBasedChannel | null | undefined): c is Lockable => Boolean(c && !c.isThread() && c.isTextBased() && "permissionOverwrites" in c);

/** False when it was locked already. What was allowed before is kept, so unlocking puts exactly that back. */
export async function lockChannel(bot: Bot, channel: Lockable, reason: string): Promise<boolean> {
  const { guild } = channel;
  const now = channel.permissionOverwrites.cache.get(guild.id);
  const previous = Object.fromEntries(LOCKED.map((p) => [p, now?.allow.has(p) ? true : now?.deny.has(p) ? false : null]));
  if (!bot.store.saveLock(guild.id, channel.id, previous)) return false;
  try {
    await channel.permissionOverwrites.edit(guild.id, { SendMessages: false, SendMessagesInThreads: false }, { reason });
  } catch (e) {
    if (refused(e)) bot.store.dropLock(channel.id);
    throw e;
  }
  return true;
}

/** False when it wasn't locked by us. */
export async function unlockChannel(bot: Bot, channel: Lockable, reason: string): Promise<boolean> {
  const previous = bot.store.lock(channel.id) as PermissionOverwriteOptions | null;
  if (!previous) return false;
  await channel.permissionOverwrites.edit(channel.guild.id, previous, { reason });
  bot.store.dropLock(channel.id);
  return true;
}

/** Every channel that ordinary members can post in now (or, for unlocking, that we locked). */
export async function setLockdown(bot: Bot, guild: Guild, on: boolean, reason: string): Promise<{ changed: number; failed: number }> {
  const me = await guild.members.fetchMe();
  let changed = 0;
  let failed = 0;
  for (const c of guild.channels.cache.values()) {
    if (!canLock(c)) continue;
    if (on ? !c.permissionsFor(guild.roles.everyone).has(["ViewChannel", "SendMessages"]) : !bot.store.lock(c.id)) continue;
    const facts = factsOf(me, c.permissionsFor(me));
    if (!checkChannelAction(on ? "lock" : "unlock", facts, facts).ok) {
      failed++;
      continue;
    }
    try {
      if (await (on ? lockChannel : unlockChannel)(bot, c, reason)) changed++;
    } catch {
      failed++;
    }
  }
  return { changed, failed };
}
