import { auditServer } from "@ancile/core";
import { ChannelType, EmbedBuilder, GuildMFALevel, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { factsOf, roleFacts } from "../discord.ts";
import { setupCard } from "../setup.ts";
import { UserError, type CommandDef } from "./types.ts";

export const serverCommands: CommandDef[] = [
  {
    data: new SlashCommandBuilder()
      .setName("setup")
      .setDescription("Set the bot up and check this server for weak spots")
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addChannelOption((o) => o.setName("log_channel").setDescription("Where staff actions are posted. Pick a staff-only channel.").addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName("alert_channel").setDescription("Where alerts, reports and appeals go. Empty = the log channel.").addChannelTypes(ChannelType.GuildText))
      .addBooleanOption((o) => o.setName("dm_members").setDescription("Tell members by DM when they are warned, timed out, kicked or banned")),
    async run(i, bot) {
      const { store, services } = bot;
      // Server admins can open any command to any role, so this one checks for itself.
      if (!i.memberPermissions.has(PermissionFlagsBits.ManageGuild)) throw new UserError("You need the Manage Server permission for that.");
      const me = await i.guild.members.fetchMe({ force: true });
      const channel = i.options.getChannel("log_channel", false, [ChannelType.GuildText]);
      const dmMembers = i.options.getBoolean("dm_members");
      const alerts = i.options.getChannel("alert_channel", false, [ChannelType.GuildText]);
      for (const c of [channel, alerts]) if (c && !c.permissionsFor(me).has(["ViewChannel", "SendMessages", "EmbedLinks"])) {
        throw new UserError(`In <#${c.id}> I need: View Channel, Send Messages, Embed Links.`);
      }
      const s = store.saveSettings(i.guildId, { ...(channel && { logChannelId: channel.id }), ...(alerts && { alertChannelId: alerts.id }), ...(dmMembers !== null && { dmMembers }) });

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

      const alert = s.alertChannelId ? i.guild.channels.cache.get(s.alertChannelId) : null;
      if (s.alertChannelId && !alert) findings.push({ level: "problem", text: "The alert channel is gone. Set a new one with /setup alert_channel." });
      else if (alert?.permissionsFor(i.guild.roles.everyone)?.has("ViewChannel")) findings.push({ level: "warning", text: `Everyone can read the alert channel <#${alert.id}>, so reports aren't private.` });

      const list = (level: string) => findings.filter((f) => f.level === level).map((f) => `- ${f.text}`).join("\n").slice(0, 1024);
      const e = new EmbedBuilder().setTitle("Ancile setup").setColor(findings.some((f) => f.level === "problem") ? 0xb52b27 : 0x5b7f95).addFields(
        { name: "Log channel", value: log ? `<#${log.id}>` : "Not set", inline: true },
        { name: "Alert channel", value: alert ? `<#${alert.id}>` : "Same as the log", inline: true },
        { name: "DM members", value: s.dmMembers ? "On" : "Off", inline: true },
        { name: "Next", value: `/security, /automod and /ai show and change the rest. AI: ${services.judge ? "connected" : "not set up"}. Links and files: ${services.inspects ? "opened by the inspector" : "not opened, the inspector isn't set up"}.` },
      );
      if (list("problem")) e.addFields({ name: "Fix these", value: list("problem") });
      if (list("warning")) e.addFields({ name: "Worth a look", value: list("warning") });
      if (!findings.length) e.setDescription("No weak spots found in the things I check.");
      // Levels and the quarantine role are for the owner and administrators.
      const card = i.guild.ownerId === i.user.id || i.memberPermissions.has(PermissionFlagsBits.Administrator) ? setupCard(bot, i.guild) : null;
      await i.editReply({ embeds: [e, ...(card?.embeds ?? [])], components: card?.components ?? [] });
    },
  },
  {
    data: new SlashCommandBuilder().setName("about").setDescription("What this bot is").setContexts(InteractionContextType.Guild),
    async run(i, { env }) {
      await i.editReply(
        [
          "**Ancile** is an open source moderation and security bot, free under the AGPL-3.0 licence.",
          `Source code: <${env.SOURCE_URL}>`,
          "What it reads and keeps: /privacy. Your own record: /why. To report a message: right-click it (or hold it on a phone), Apps, Report message.",
        ].join("\n"),
      );
    },
  },
];
