import { auditServer } from "@ancile/core";
import { ChannelType, EmbedBuilder, GuildMFALevel, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { factsOf, roleFacts } from "../discord.ts";
import { UserError, type CommandDef } from "./types.ts";

export const serverCommands: CommandDef[] = [
  {
    data: new SlashCommandBuilder()
      .setName("setup")
      .setDescription("Set the bot up and check this server for weak spots")
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addChannelOption((o) => o.setName("log_channel").setDescription("Where staff actions are posted. Pick a staff-only channel.").addChannelTypes(ChannelType.GuildText))
      .addBooleanOption((o) => o.setName("dm_members").setDescription("Tell members by DM when they are warned, timed out, kicked or banned")),
    async run(i, { store }) {
      // Server admins can open any command to any role, so this one checks for itself.
      if (!i.memberPermissions.has(PermissionFlagsBits.ManageGuild)) throw new UserError("You need the Manage Server permission for that.");
      const me = await i.guild.members.fetchMe({ force: true });
      const channel = i.options.getChannel("log_channel", false, [ChannelType.GuildText]);
      const dmMembers = i.options.getBoolean("dm_members");
      if (channel && !channel.permissionsFor(me).has(["ViewChannel", "SendMessages", "EmbedLinks"])) {
        throw new UserError(`In <#${channel.id}> I need: View Channel, Send Messages, Embed Links.`);
      }
      const s = store.saveSettings(i.guildId, { ...(channel && { logChannelId: channel.id }), ...(dmMembers !== null && { dmMembers }) });

      const findings = auditServer({
        bot: factsOf(me),
        roles: roleFacts(i.guild),
        verificationLevel: i.guild.verificationLevel,
        staffNeed2fa: i.guild.mfaLevel === GuildMFALevel.Elevated,
      });
      const log = s.logChannelId ? i.guild.channels.cache.get(s.logChannelId) : null;
      if (!s.logChannelId) findings.push({ level: "warning", text: "No log channel yet. Set one with /setup log_channel." });
      else if (!log) findings.push({ level: "problem", text: "The log channel is gone. Set a new one with /setup log_channel." });
      else if (log.permissionsFor(i.guild.roles.everyone)?.has("ViewChannel")) findings.push({ level: "warning", text: `Everyone can read the log channel <#${log.id}>.` });

      const list = (level: string) => findings.filter((f) => f.level === level).map((f) => `- ${f.text}`).join("\n").slice(0, 1024);
      const e = new EmbedBuilder().setTitle("Ancile setup").setColor(findings.some((f) => f.level === "problem") ? 0xb52b27 : 0x5b7f95).addFields(
        { name: "Log channel", value: log ? `<#${log.id}>` : "Not set", inline: true },
        { name: "DM members", value: s.dmMembers ? "On" : "Off", inline: true },
      );
      if (list("problem")) e.addFields({ name: "Fix these", value: list("problem") });
      if (list("warning")) e.addFields({ name: "Worth a look", value: list("warning") });
      if (!findings.length) e.setDescription("No weak spots found in the things I check.");
      await i.editReply({ embeds: [e] });
    },
  },
  {
    data: new SlashCommandBuilder().setName("about").setDescription("What this bot is and what it keeps").setContexts(InteractionContextType.Guild),
    async run(i, { sourceUrl }) {
      await i.editReply(
        [
          "**Ancile** is an open source moderation and security bot, free under the AGPL-3.0 licence.",
          `Source code: <${sourceUrl}>`,
          "It keeps staff actions with their reasons, staff notes and this server's settings. It doesn't read or keep your messages.",
        ].join("\n"),
      );
    },
  },
];
