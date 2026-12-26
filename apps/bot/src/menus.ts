import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder, type Guild, type GuildMember, type GuildTextBasedChannel, type Message } from "discord.js";
import { z } from "zod";
import { BLUE } from "./alerts.ts";
import { checkGiveable } from "./commands/security.ts";
import { UserError, type Bot } from "./context.ts";

export const menuSchema = z.object({
  title: z.string().min(1).max(200),
  text: z.string().max(1500).default(""),
  style: z.enum(["buttons", "menu", "reactions"]).default("buttons"),
  /** 0 = as many as they like. 1 = picking one drops the others. */
  max: z.number().int().min(0).max(25).default(0),
  needRoleId: z.string().nullable().default(null),
  /** Take the role away again after this long. Null = keep. */
  hours: z.number().int().min(1).max(8760).nullable().default(null),
  items: z.array(z.object({ roleId: z.string(), label: z.string().max(80), emoji: z.string().max(80).nullable() })).min(1).max(20),
});
export type Menu = z.infer<typeof menuSchema>;

const PIECE = /(<a?:\w+:\d+>|\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\ufe0f|\u200d\p{Extended_Pictographic})*|\p{Regional_Indicator}{2})?\s*<@&(\d+)>/gu;

/** Reads "🎮 @Gamer 🎨 @Artist". The emoji is optional. */
export const readItems = (text: string): { roleId: string; emoji: string | null }[] => [...text.matchAll(PIECE)].map((m) => ({ roleId: m[2]!, emoji: m[1] ?? null }));

const emojiKey = (e: string) => /<a?:\w+:(\d+)>/.exec(e)?.[1] ?? e.replace(/\ufe0f/g, "");

function look(menu: Menu): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] } {
  const lines = menu.style === "reactions" ? menu.items.map((i) => `${i.emoji} <@&${i.roleId}>`).join("\n") : "";
  const hints = [menu.max === 1 ? "Pick one." : menu.max ? `Pick up to ${menu.max}.` : "", menu.needRoleId ? `Only for <@&${menu.needRoleId}>.` : "", menu.hours ? `The role lasts ${menu.hours} hours.` : ""].filter(Boolean).join(" ");
  const embed = new EmbedBuilder().setTitle(menu.title).setColor(BLUE);
  const text = [menu.text, lines, hints].filter(Boolean).join("\n\n");
  if (text) embed.setDescription(text);
  if (menu.style === "reactions") return { embeds: [embed], components: [] };
  if (menu.style === "menu") {
    const select = new StringSelectMenuBuilder().setCustomId("roles").setPlaceholder("Choose your roles").setMinValues(0).setMaxValues(menu.max ? Math.min(menu.max, menu.items.length) : menu.items.length)
      .addOptions(menu.items.map((i) => ({ label: i.label, value: i.roleId, ...(i.emoji && { emoji: i.emoji }) })));
    return { embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] };
  }
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let n = 0; n < menu.items.length; n += 5) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(menu.items.slice(n, n + 5).map((i) => {
      const b = new ButtonBuilder().setCustomId(`role:${i.roleId}`).setLabel(i.label).setStyle(ButtonStyle.Secondary);
      return i.emoji ? b.setEmoji(i.emoji) : b;
    })));
  }
  return { embeds: [embed], components: rows };
}

export async function postMenu(bot: Bot, channel: GuildTextBasedChannel, by: GuildMember, menu: Menu): Promise<Message<true>> {
  const { guild } = channel;
  if (new Set(menu.items.map((i) => i.roleId)).size !== menu.items.length) throw new UserError("Each role can only be listed once.");
  for (const i of menu.items) checkGiveable({ guild, member: by }, guild.roles.cache.get(i.roleId));
  if (menu.style === "reactions") {
    if (menu.items.some((i) => !i.emoji)) throw new UserError("With reactions, put an emoji before every role.");
    if (new Set(menu.items.map((i) => emojiKey(i.emoji!))).size !== menu.items.length) throw new UserError("Each role needs its own emoji.");
  }
  const m = await channel.send(look(menu));
  bot.store.saveMenu(m.id, guild.id, channel.id, menu);
  if (menu.style === "reactions") for (const i of menu.items) await m.react(i.emoji!);
  return m;
}

function menuOf(bot: Bot, guildId: string, messageId: string): Menu {
  const saved = bot.store.menu(guildId, messageId);
  const r = menuSchema.safeParse(saved?.json);
  if (!r.success) throw new UserError("This role menu is no longer active.");
  return r.data;
}

/** The rights of a role can change after the menu was posted, so it is checked again each time. */
export function safeRole(guild: Guild, id: string): boolean {
  try {
    checkGiveable({ guild, member: null }, guild.roles.cache.get(id));
    return true;
  } catch {
    return false;
  }
}

/** Gives and takes roles so the member has `want` out of this menu's roles. */
async function setRoles(bot: Bot, m: GuildMember, menu: Menu, want: Set<string>): Promise<{ added: string[]; removed: string[] }> {
  if (menu.needRoleId && !m.roles.cache.has(menu.needRoleId)) throw new UserError(`You need <@&${menu.needRoleId}> for this.`);
  if (bot.store.quarantine(m.guild.id, m.id)) throw new UserError("You're in quarantine.");
  const mine = menu.items.map((i) => i.roleId);
  const added = mine.filter((r) => want.has(r) && !m.roles.cache.has(r));
  const removed = mine.filter((r) => !want.has(r) && m.roles.cache.has(r));
  if (added.some((r) => !safeRole(m.guild, r))) throw new UserError("I can't give that role any more. Please tell the staff.");
  if (added.length) await m.roles.add(added, "Ancile: role menu");
  if (removed.length) await m.roles.remove(removed, "Ancile: role menu");
  for (const roleId of added) if (menu.hours) bot.store.setTempRole({ guildId: m.guild.id, userId: m.id, roleId }, Date.now() + menu.hours * 3_600_000);
  for (const roleId of removed) bot.store.dropTempRole({ guildId: m.guild.id, userId: m.id, roleId });
  return { added, removed };
}

const told = (r: { added: string[]; removed: string[] }) =>
  [r.added.length ? `Added ${r.added.map((x) => `<@&${x}>`).join(" ")}.` : "", r.removed.length ? `Removed ${r.removed.map((x) => `<@&${x}>`).join(" ")}.` : ""].filter(Boolean).join(" ") || "Nothing changed.";

export async function pressRole(bot: Bot, m: GuildMember, messageId: string, roleId: string): Promise<string> {
  const menu = menuOf(bot, m.guild.id, messageId);
  if (!menu.items.some((i) => i.roleId === roleId)) throw new UserError("That role isn't on this menu any more.");
  const have = new Set(menu.items.map((i) => i.roleId).filter((r) => m.roles.cache.has(r)));
  if (have.has(roleId)) have.delete(roleId);
  else {
    if (menu.max === 1) have.clear();
    else if (menu.max && have.size >= menu.max) throw new UserError(`You can have ${menu.max} of these. Press one you have to drop it first.`);
    have.add(roleId);
  }
  return told(await setRoles(bot, m, menu, have));
}

export async function chooseRoles(bot: Bot, m: GuildMember, messageId: string, chosen: string[]): Promise<string> {
  const menu = menuOf(bot, m.guild.id, messageId);
  return told(await setRoles(bot, m, menu, new Set(chosen)));
}

/** For classic reactions. Returns emoji of the member's that should be taken off again. */
export async function reactRole(bot: Bot, m: GuildMember, messageId: string, emoji: { id: string | null; name: string | null }, on: boolean): Promise<string[]> {
  if (!bot.store.menu(m.guild.id, messageId)) return [];
  const menu = menuOf(bot, m.guild.id, messageId);
  const key = emoji.id ?? emojiKey(emoji.name ?? "");
  const item = menu.items.find((i) => i.emoji && emojiKey(i.emoji) === key);
  if (!item || menu.style !== "reactions") return [];
  const have = new Set(menu.items.map((i) => i.roleId).filter((r) => m.roles.cache.has(r)));
  if (!on) {
    have.delete(item.roleId);
    await setRoles(bot, m, menu, have);
    return [];
  }
  let off: string[] = [];
  if (menu.max === 1) {
    off = menu.items.filter((i) => i !== item && have.has(i.roleId)).map((i) => emojiKey(i.emoji!));
    have.clear();
  } else if (menu.max && have.size >= menu.max) return [key];
  have.add(item.roleId);
  try {
    await setRoles(bot, m, menu, have);
  } catch (e) {
    if (e instanceof UserError) return [key];
    throw e;
  }
  return off;
}

export async function endTempRoles(bot: Bot): Promise<void> {
  for (const t of bot.store.dueTempRoles()) {
    const guild = bot.client.guilds.cache.get(t.guildId);
    if (guild && !guild.available) continue;
    try {
      await guild?.members.removeRole({ user: t.userId, role: t.roleId, reason: "Ancile: the role's time is up" });
    } catch {
      // They left, or the role is gone. Either way there is nothing to take.
    }
    bot.store.dropTempRole(t);
  }
}
