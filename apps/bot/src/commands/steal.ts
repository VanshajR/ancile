import { ApplicationCommandType, ContextMenuCommandBuilder, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type Guild, type GuildMember } from "discord.js";
import { refusals, runSteps } from "../operator.ts";
import { reads } from "../steps.ts";
import { emojiIn, lootOf, stealSteps, type Loot } from "../steal.ts";
import { UserError, type Bot } from "../context.ts";
import type { CommandDef, MenuCommandDef } from "./types.ts";

/** The same step, with the same checks, as asking the bot for it. */
async function steal(bot: Bot, guild: Guild, staff: GuildMember, loot: Loot, name: string | undefined, request: string): Promise<string> {
  const r = { bot, guild, staff, request };
  const steps = stealSteps(loot, { ...(name && { name }) });
  if (!steps.length) throw new UserError("I see no custom emoji or sticker there. The standard ones work everywhere already.");
  const no = await refusals(r, steps);
  if (no.length) throw new UserError(no.join(" "));
  return (await runSteps(r, steps)).lines.join("\n").slice(0, 1900);
}

export const stealCommand: CommandDef = {
  data: new SlashCommandBuilder().setName("steal").setDescription("Copy custom emoji or stickers from another server to this one").setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.CreateGuildExpressions)
    .addStringOption((o) => o.setName("emoji").setDescription("Paste one or more custom emoji").setMaxLength(1000))
    .addStringOption((o) => o.setName("message").setDescription("Or the link of a message on this server that has the emoji or sticker").setMaxLength(200))
    .addStringOption((o) => o.setName("name").setDescription("Another name, when it is just one").setMinLength(2).setMaxLength(32)),
  async run(i, bot) {
    const name = i.options.getString("name")?.replaceAll(":", "").trim();
    if (name && !/^\w{2,32}$/.test(name)) throw new UserError("A name can have letters, digits and underscores, 2 to 32 of them.");
    const link = i.options.getString("message");
    let loot: Loot = { emoji: emojiIn(i.options.getString("emoji") ?? ""), stickers: [] };
    if (link) {
      const [, guildId, channelId, messageId] = /channels\/(\d+)\/(\d+)\/(\d+)/.exec(link) ?? [];
      const channel = guildId === i.guildId ? i.guild.channels.cache.get(channelId!) : null;
      // Only what they could open themselves.
      const from = reads(channel, i.member) && channel.isTextBased() ? await channel.messages.fetch(messageId!).catch(() => null) : null;
      if (!from) throw new UserError("I can't find that message. Use Copy Message Link on a message of this server.");
      loot = lootOf(from);
    }
    await i.editReply(await steal(bot, i.guild, i.member, loot, name, "/steal"));
  },
};

export const stealMenu: MenuCommandDef = {
  data: new ContextMenuCommandBuilder().setName("Steal emoji or sticker").setType(ApplicationCommandType.Message).setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(PermissionFlagsBits.CreateGuildExpressions),
  async run(i, bot) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await i.editReply(await steal(bot, i.guild, i.member, lootOf(i.targetMessage), undefined, "Steal emoji or sticker"));
  },
};
