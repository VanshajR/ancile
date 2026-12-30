import { ChannelType, EmbedBuilder, PermissionFlagsBits, type ActionRowBuilder, type AttachmentBuilder, type ButtonBuilder, type Guild, type Message, type OverwriteResolvable } from "discord.js";
import { errorText, type Bot } from "./context.ts";

export const RED = 0xb52b27;
export const AMBER = 0xe0a030;
export const BLUE = 0x5b7f95;
export const GREEN = 0x4f9a6a;

export interface Alert {
  embeds: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder>[];
  files?: AttachmentBuilder[];
  /** Also ping the owner in the channel. For attacks only. */
  owner?: boolean;
}

/** Roles that see the bot's channels: anyone who moderates. Administrators see every channel anyway. */
const STAFF = PermissionFlagsBits.ManageMessages | PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.KickMembers | PermissionFlagsBits.BanMembers | PermissionFlagsBits.ManageGuild;

/**
 * Every server gets its two channels, so nothing has to go to anyone's DMs: ancile-logs for what was done, ancile-flags for
 * what staff should look at. Made once, visible to staff only; a channel picked with /setup is used instead, and one that was
 * deleted is made again. Without the Manage Channels permission nothing is made.
 */
export async function ensureChannels(bot: Bot, guild: Guild): Promise<void> {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) return;
  const s = bot.store.settings(guild.id);
  const view = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;
  const overwrites: OverwriteResolvable[] = [
    { id: guild.id, deny: PermissionFlagsBits.ViewChannel },
    { id: me.id, allow: view | PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.AttachFiles },
    ...guild.roles.cache.filter((r) => r.id !== guild.id && !r.managed && (r.permissions.bitfield & STAFF) !== 0n).map((r) => ({ id: r.id, allow: view })),
  ];
  const make = async (name: string, topic: string) => (await guild.channels.create({ name, type: ChannelType.GuildText, topic, permissionOverwrites: overwrites, reason: "Ancile's own channel" })).id;
  const gone = (id: string | null) => !id || !guild.channels.cache.has(id);
  const change: { logChannelId?: string; alertChannelId?: string } = {};
  try {
    if (gone(s.logChannelId)) change.logChannelId = await make("ancile-logs", "What Ancile and staff did. Staff only.");
    if (gone(s.alertChannelId)) change.alertChannelId = await make("ancile-flags", "Things for staff to look at: reports, AI cards, attacks. Staff only.");
  } catch (e) {
    console.error(`Couldn't make Ancile's channels in server ${guild.id}:`, errorText(e));
  }
  if (change.logChannelId || change.alertChannelId) bot.store.saveSettings(guild.id, change);
}

/** Posts where staff look: the flags channel, else the log channel. A DM only for an attack in a server where no channel can be made. */
export async function alertStaff(bot: Bot, guild: Guild, a: Alert): Promise<Message | null> {
  const s = bot.store.settings(guild.id);
  const { owner, ...body } = a;
  const post = async (ids: (string | null)[]): Promise<Message | null> => {
    for (const id of ids) {
      if (!id) continue;
      try {
        const channel = await guild.channels.fetch(id);
        // An attack pings the owner right there, which reaches them like a DM would.
        if (channel?.isTextBased()) return await channel.send(owner ? { ...body, content: `<@${guild.ownerId}>`, allowedMentions: { users: [guild.ownerId] } } : body);
      } catch (e) {
        console.error(`Couldn't post an alert in server ${guild.id}:`, errorText(e));
      }
    }
    return null;
  };
  let posted = await post([s.alertChannelId, s.logChannelId]);
  if (!posted) {
    // Both gone or never made: make them now and try again.
    await ensureChannels(bot, guild);
    const again = bot.store.settings(guild.id);
    posted = await post([again.alertChannelId, again.logChannelId]);
  }
  // Only when no channel can be made at all does an attack still reach the owner, by DM, rather than not at all.
  if (!posted && owner) {
    const text = a.embeds.map((e) => EmbedBuilder.from(e.toJSON()).setFooter({ text: guild.name }));
    await bot.client.users.send(guild.ownerId, { embeds: text }).catch(() => undefined);
  }
  return posted;
}
