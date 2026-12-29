import { mayUse, type AccessVerdict, type Capability } from "@ancile/core";
import { PermissionFlagsBits, type GuildMember } from "discord.js";
import { UserError, type Bot } from "./context.ts";

export const whoOf = (m: GuildMember) => ({
  isOwner: m.guild.ownerId === m.id,
  isAdmin: m.permissions.has(PermissionFlagsBits.Administrator),
  roleIds: [...m.roles.cache.keys()],
});

/** Ancile's own staff levels for this person. Discord's permissions are checked as well, elsewhere. */
export const check = (bot: Bot, m: GuildMember, cap: Capability): AccessVerdict => mayUse(bot.store.settings(m.guild.id).access, whoOf(m), cap);

export function need(bot: Bot, m: GuildMember, cap: Capability): void {
  const v = check(bot, m, cap);
  if (!v.ok) throw new UserError(v.why);
}

/** Only the owner and administrators change who may do what, so nobody can raise their own level. */
export function needAdmin(m: GuildMember): void {
  if (m.guild.ownerId !== m.id && !m.permissions.has(PermissionFlagsBits.Administrator)) throw new UserError("Only the server owner and administrators can change staff levels.");
}

/** Tells the log channel who changed staff levels. */
export async function logAccess(bot: Bot, guild: GuildMember["guild"], text: string): Promise<void> {
  const id = bot.store.settings(guild.id).logChannelId;
  if (!id) return;
  const channel = await guild.channels.fetch(id).catch(() => null);
  if (channel?.isTextBased()) await channel.send({ content: text.slice(0, 1900), allowedMentions: { parse: [] } }).catch(() => undefined);
}
