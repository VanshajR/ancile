import type { ActionKind } from "@ancile/core";
import {
  ActionRowBuilder, ApplicationCommandType, ButtonBuilder, ButtonStyle, ChannelType, ContextMenuCommandBuilder, escapeMarkdown, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, time, TimestampStyles,
} from "discord.js";
import { caseTitle } from "../discord.ts";
import { menuSchema, postMenu, readItems } from "../menus.ts";
import { reportForm } from "../reports.ts";
import { stealMenu } from "./steal.ts";
import { UserError, type CommandDef, type MenuCommandDef } from "./types.ts";

const server = (name: string, about: string) => new SlashCommandBuilder().setName(name).setDescription(about).setContexts(InteractionContextType.Guild);

const roles: CommandDef = {
  data: server("roles", "Let members pick their own roles").setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addChannelOption((o) => o.setName("channel").setDescription("Where to post it").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true))
    .addStringOption((o) => o.setName("title").setDescription("The heading").setMaxLength(200).setRequired(true))
    .addStringOption((o) => o.setName("roles").setDescription("An emoji and a role, again and again: 🎮 @Gamer 🎨 @Artist").setMaxLength(2000).setRequired(true))
    .addStringOption((o) => o.setName("text").setDescription("Shown under the heading").setMaxLength(1500))
    .addStringOption((o) => o.setName("style").setDescription("Buttons if you don't choose").addChoices({ name: "Buttons", value: "buttons" }, { name: "Drop-down list", value: "menu" }, { name: "Reactions", value: "reactions" }))
    .addIntegerOption((o) => o.setName("max").setDescription("How many each member can have. 1 = picking one drops the other").setMinValue(1).setMaxValue(20))
    .addRoleOption((o) => o.setName("needs").setDescription("Only members with this role can use it"))
    .addIntegerOption((o) => o.setName("hours").setDescription("Take the role away again after this many hours").setMinValue(1).setMaxValue(8760)) as SlashCommandBuilder,
  async run(i, bot) {
    if (!i.memberPermissions.has(PermissionFlagsBits.ManageRoles)) throw new UserError("You need the Manage Roles permission for that.");
    const channel = i.options.getChannel("channel", true, [ChannelType.GuildText, ChannelType.GuildAnnouncement]);
    if (!channel.permissionsFor(i.member).has(["ViewChannel", "SendMessages"])) throw new UserError("You can't post in that channel yourself.");
    const style = i.options.getString("style") ?? "buttons";
    const mine = channel.permissionsFor(i.guild.members.me!);
    if (!mine.has(["ViewChannel", "SendMessages", "EmbedLinks"]) || (style === "reactions" && !mine.has(["AddReactions", "ReadMessageHistory"]))) throw new UserError(`In <#${channel.id}> I need: View Channel, Send Messages, Embed Links${style === "reactions" ? ", Add Reactions, Read Message History" : ""}.`);
    const items = readItems(i.options.getString("roles", true)).map((x) => ({ ...x, label: i.guild.roles.cache.get(x.roleId)?.name.slice(0, 80) ?? "?" }));
    if (!items.length) throw new UserError("I found no roles in that. Mention them, like: 🎮 @Gamer 🎨 @Artist");
    if (items.length > 20) throw new UserError("At most 20 roles in one menu.");
    const menu = menuSchema.parse({ title: i.options.getString("title", true), text: i.options.getString("text") ?? "", style, max: i.options.getInteger("max") ?? 0, needRoleId: i.options.getRole("needs")?.id ?? null, hours: i.options.getInteger("hours"), items });
    const m = await postMenu(bot, channel, i.member, menu);
    await i.editReply(`Posted: ${m.url}\nTo remove the menu, delete that message.`);
  },
};

const welcome: CommandDef = {
  data: server("welcome", "Greet new members").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) =>
      s.setName("set").setDescription("Set the message")
        .addChannelOption((o) => o.setName("channel").setDescription("Where").addChannelTypes(ChannelType.GuildText).setRequired(true))
        .addStringOption((o) => o.setName("text").setDescription("{user} = the new member, {server} = the server, {count} = number of members").setMaxLength(1500).setRequired(true)))
    .addSubcommand((s) => s.setName("off").setDescription("Stop greeting")) as SlashCommandBuilder,
  async run(i, bot) {
    if (!i.memberPermissions.has(PermissionFlagsBits.ManageGuild)) throw new UserError("You need the Manage Server permission for that.");
    if (i.options.getSubcommand() === "off") {
      bot.store.saveSettings(i.guildId, { welcome: { channelId: null, text: "" } });
      return void (await i.editReply("New members are no longer greeted."));
    }
    const channel = i.options.getChannel("channel", true, [ChannelType.GuildText]);
    if (!channel.permissionsFor(i.guild.members.me!).has(["ViewChannel", "SendMessages"])) throw new UserError(`I can't post in <#${channel.id}>.`);
    const text = i.options.getString("text", true).replaceAll("\\n", "\n");
    bot.store.saveSettings(i.guildId, { welcome: { channelId: channel.id, text } });
    await i.editReply(`New members are greeted in <#${channel.id}>. It will look like this:\n\n${text.replaceAll("{user}", `<@${i.user.id}>`).replaceAll("{server}", i.guild.name).replaceAll("{count}", String(i.guild.memberCount))}`.slice(0, 2000));
  },
};

/** What members may see of their own record. Notes, incidents and who did it stay with staff. */
const SHOWN = new Set<ActionKind>(["warn", "timeout", "untimeout", "kick", "ban", "unban", "quarantine", "release", "delete"]);
const APPEALABLE = new Set<ActionKind>(["warn", "timeout", "ban", "quarantine", "delete"]);

const why: CommandDef = {
  data: server("why", "See what staff or the bot did to you here, and why"),
  async run(i, bot) {
    const cases = bot.store.casesFor(i.guildId, i.user.id, 25).cases.filter((c) => c.status === "done" && SHOWN.has(c.kind)).slice(0, 8);
    if (!cases.length) return void (await i.editReply("Nothing. You have a clean record here."));
    const lines = cases.map((c) => `**#${c.number} ${caseTitle(c)}** ${time(Math.floor(c.createdAt / 1000), TimestampStyles.RelativeTime)}: ${escapeMarkdown(c.reason.slice(0, 180))}`);
    const buttons = cases.filter((c) => APPEALABLE.has(c.kind)).slice(0, 5).map((c) => new ButtonBuilder().setCustomId(`appeal:${i.guildId}:${c.number}`).setLabel(`Appeal #${c.number}`).setStyle(ButtonStyle.Secondary));
    await i.editReply({ content: lines.join("\n").slice(0, 2000), components: buttons.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)] : [] });
  },
};

const privacy: CommandDef = {
  data: server("privacy", "What this bot reads, keeps and sends elsewhere"),
  async run(i, bot) {
    const s = bot.store.settings(i.guildId).ai;
    const { env, services } = bot;
    const reads = services.judge && s.mode !== "off";
    const where = env.AI_PROVIDER === "anthropic" ? "Anthropic" : env.AI_BASE_URL ? new URL(env.AI_BASE_URL).host : "OpenAI";
    const what = { reports: "messages that are reported", suspicious: "messages that are reported or look suspicious", all: "every message in channels it can see" }[s.scan];
    await i.editReply([
      "**Reads:** messages in channels it can see, to check them for spam, scams and this server's rules.",
      "**Keeps:** staff actions with their reasons, staff notes, reports, and which roles people have (in backups). Ordinary messages aren't stored. The text of a removed message is kept for 30 days so that staff can judge an appeal. Texts staff have judged are kept as examples for the AI.",
      reads ? `**Sends to an AI (${where}):** ${what}, with up to 8 messages before them, user names and pictures.` : "**AI:** doesn't read messages on this server.",
      services.operator && s.operator ? `When staff ask the bot to do something, what it looks up for that also goes to the AI (${where}).` : "",
      env.OPENAI_MODERATION_KEY && reads ? "Message texts and pictures are also checked by OpenAI's moderation service." : "",
      services.inspects && bot.store.settings(i.guildId).automod.followLinks ? "**Opens links** to see where they lead. The site sees the bot's address, not yours." : "",
      "**Your data:** see your record with /why. To have it erased, ask an administrator to use /case erase.",
    ].filter(Boolean).join("\n"));
  },
};

export const communityCommands: CommandDef[] = [roles, welcome, why, privacy];

const report: MenuCommandDef = {
  data: new ContextMenuCommandBuilder().setName("Report message").setType(ApplicationCommandType.Message).setContexts(InteractionContextType.Guild),
  async run(i) {
    await i.showModal(reportForm(i.targetMessage));
  },
};

export const menuCommands = new Map([report, stealMenu].map((c) => [c.data.name, c]));
