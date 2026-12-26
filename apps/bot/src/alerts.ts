import { EmbedBuilder, type ActionRowBuilder, type AttachmentBuilder, type ButtonBuilder, type Guild, type Message } from "discord.js";
import { errorText, type Bot } from "./context.ts";

export const RED = 0xb52b27;
export const AMBER = 0xe0a030;
export const BLUE = 0x5b7f95;
export const GREEN = 0x4f9a6a;

export interface Alert {
  embeds: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder>[];
  files?: AttachmentBuilder[];
  /** Also DM the owner. For attacks only. */
  owner?: boolean;
}

/** Posts where staff look: the alert channel, else the log channel, else the owner's DMs. */
export async function alertStaff(bot: Bot, guild: Guild, a: Alert): Promise<Message | null> {
  const s = bot.store.settings(guild.id);
  const { owner, ...body } = a;
  let posted: Message | null = null;
  for (const id of [s.alertChannelId, s.logChannelId]) {
    if (!id || posted) continue;
    try {
      const channel = await guild.channels.fetch(id);
      if (channel?.isTextBased()) posted = await channel.send(body);
    } catch (e) {
      console.error(`Couldn't post an alert in server ${guild.id}:`, errorText(e));
    }
  }
  if (owner || !posted) {
    // Buttons need the server around them, so the DM is only the text.
    const text = a.embeds.map((e) => EmbedBuilder.from(e.toJSON()).setFooter({ text: guild.name }));
    await bot.client.users.send(guild.ownerId, { embeds: text }).catch(() => undefined);
  }
  return posted;
}
