import { randomBytes, createCipheriv, createDecipheriv, scryptSync } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { diffSnapshots, gainsDanger, snapshotSchema, type Change } from "@ancile/core";
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, time, TimestampStyles,
  type Role, type SlashCommandSubcommandBuilder,
} from "discord.js";
import { alertStaff, BLUE } from "../alerts.ts";
import { describeRestore, restore, saveBackup, takeSnapshot } from "../backup.ts";
import { confirm } from "../confirm.ts";
import type { Command } from "../discord.ts";
import { endRaid } from "../security.ts";
import { exceptionsText } from "../tuning.ts";
import { UserError, type CommandDef, type Context } from "./types.ts";

const LEVELS = [{ name: "Low", value: "low" }, { name: "Normal", value: "normal" }, { name: "High", value: "high" }] as const;
const onOff = (b: boolean) => (b ? "On" : "Off");
const need = (i: Command, p: keyof typeof PermissionFlagsBits, label: string) => {
  if (!i.memberPermissions.has(PermissionFlagsBits[p])) throw new UserError(`You need the ${label} permission for that.`);
};
const enabled = (s: SlashCommandSubcommandBuilder) => s.addBooleanOption((o) => o.setName("enabled").setDescription("On or off"));
const level = (s: SlashCommandSubcommandBuilder) => s.addStringOption((o) => o.setName("sensitivity").setDescription("High reacts sooner, and is wrong more often").addChoices(...LEVELS));

/** Only the options that were given, so the others keep their value. */
export function given(i: Command, names: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(names).flatMap(([option, key]) => {
    const v = i.options.get(option)?.value;
    return v === undefined ? [] : [[key, v]];
  }));
}

function overview(i: Command, bot: Context): EmbedBuilder {
  const s = bot.store.settings(i.guildId);
  const last = bot.store.backups(i.guildId)[0];
  return new EmbedBuilder().setTitle("Security").setColor(BLUE).addFields(
    { name: "Anti-nuke", value: `${onOff(s.antinuke.enabled)}, sensitivity ${s.antinuke.sensitivity}, repairs ${onOff(s.antinuke.repair).toLowerCase()}` },
    { name: "Anti-raid", value: `${onOff(s.raid.enabled)}, sensitivity ${s.raid.sensitivity}, raiders get: ${s.raid.action}${bot.raid.active(i.guildId, Date.now()) ? "\n**Raid mode is on right now**" : ""}` },
    { name: "Spam", value: `${onOff(s.heat.enabled)}, sensitivity ${s.heat.sensitivity}` },
    { name: "Joining", value: `Minimum account age: ${s.gate.minAgeHours ? `${s.gate.minAgeHours} hours` : "none"}. Profile picture needed: ${s.gate.needAvatar ? "yes" : "no"}. Verification: ${s.verifyRoleId ? `<@&${s.verifyRoleId}>` : "off"}` },
    { name: "Backups", value: `${s.backups.enabled ? "Twice a day" : "Off"}. Latest: ${last ? time(Math.floor(last.createdAt / 1000), TimestampStyles.RelativeTime) : "none yet"}` },
    { name: "Off in single channels", value: exceptionsText(s, ["flood"]) ?? "Nothing. Tag me and say for example: disable anti-flood in this channel" },
    { name: "Trusted by the owner", value: s.trustedIds.map((id) => `<@${id}>`).join(" ") || "Nobody" },
  );
}

const security: CommandDef = {
  data: new SlashCommandBuilder().setName("security").setDescription("Protection against nukes, raids and spam").setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName("view").setDescription("Show all security settings"))
    .addSubcommand((s) => level(enabled(s.setName("antinuke").setDescription("Stops people who mass delete, ban or kick"))).addBooleanOption((o) => o.setName("repair").setDescription("Undo the damage by itself")))
    .addSubcommand((s) =>
      level(enabled(s.setName("raid").setDescription("Stops waves of suspicious accounts")))
        .addStringOption((o) => o.setName("action").setDescription("What raiders get").addChoices({ name: "Kick", value: "kick" }, { name: "Ban", value: "ban" }, { name: "Timeout for a day", value: "timeout" })))
    .addSubcommand((s) => level(enabled(s.setName("spam").setDescription("Times out people who flood the chat"))))
    .addSubcommand((s) =>
      s.setName("joining").setDescription("Who may join")
        .addIntegerOption((o) => o.setName("min_age_hours").setDescription("Kick accounts younger than this. 0 = no limit").setMinValue(0).setMaxValue(8760))
        .addBooleanOption((o) => o.setName("need_avatar").setDescription("Kick accounts without a profile picture")))
    .addSubcommand((s) => s.setName("backups").setDescription("Automatic backups").addBooleanOption((o) => o.setName("enabled").setDescription("On or off").setRequired(true)))
    .addSubcommand((s) =>
      s.setName("trust").setDescription("Owner only: people and bots with a higher anti-nuke limit")
        .addUserOption((o) => o.setName("user").setDescription("Who").setRequired(true))
        .addBooleanOption((o) => o.setName("trusted").setDescription("Trust them, or stop trusting them").setRequired(true)))
    .addSubcommand((s) => s.setName("end_raid").setDescription("End raid mode and open invites again")) as SlashCommandBuilder,
  async run(i, bot) {
    need(i, "ManageGuild", "Manage Server");
    const sub = i.options.getSubcommand();
    if (sub === "trust" || (sub === "antinuke" && i.options.get("enabled")?.value === false)) {
      // Otherwise a hacked admin would simply switch the protection off first.
      if (i.user.id !== i.guild.ownerId) throw new UserError("Only the server owner can do that.");
    }
    if (sub === "trust") {
      const user = i.options.getUser("user", true);
      const now = new Set(bot.store.settings(i.guildId).trustedIds);
      if (i.options.getBoolean("trusted", true)) now.add(user.id);
      else now.delete(user.id);
      if (now.size > 50) throw new UserError("At most 50 can be trusted.");
      bot.store.saveSettings(i.guildId, { trustedIds: [...now] });
    } else if (sub === "end_raid") await endRaid(bot, i.guild);
    else if (sub === "antinuke") bot.store.saveSettings(i.guildId, { antinuke: given(i, { enabled: "enabled", sensitivity: "sensitivity", repair: "repair" }) });
    else if (sub === "raid") bot.store.saveSettings(i.guildId, { raid: given(i, { enabled: "enabled", sensitivity: "sensitivity", action: "action" }) });
    else if (sub === "spam") bot.store.saveSettings(i.guildId, { heat: given(i, { enabled: "enabled", sensitivity: "sensitivity" }) });
    else if (sub === "joining") bot.store.saveSettings(i.guildId, { gate: given(i, { min_age_hours: "minAgeHours", need_avatar: "needAvatar" }) });
    else if (sub === "backups") bot.store.saveSettings(i.guildId, { backups: { enabled: i.options.getBoolean("enabled", true) } });
    await i.editReply({ embeds: [overview(i, bot)] });
  },
};

const MAGIC = Buffer.from("ANCILE1\n");

export function sealBackup(json: string, passphrase: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", scryptSync(passphrase, salt, 32), iv);
  const body = Buffer.concat([c.update(gzipSync(json)), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}

export function openBackup(file: Buffer, passphrase: string): string {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw new UserError("That isn't an Ancile backup file.");
  const at = MAGIC.length;
  try {
    const d = createDecipheriv("aes-256-gcm", scryptSync(passphrase, file.subarray(at, at + 16), 32), file.subarray(at + 16, at + 28), { authTagLength: 16 });
    d.setAuthTag(file.subarray(at + 28, at + 44));
    return gunzipSync(Buffer.concat([d.update(file.subarray(at + 44)), d.final()]), { maxOutputLength: 64 * 1024 * 1024 }).toString("utf8");
  } catch {
    throw new UserError("Wrong passphrase, or the file is damaged.");
  }
}

const SIGN = { added: "+", removed: "-", changed: "~" };
export function describeChanges(list: Change[], max = 1800): string {
  if (!list.length) return "Nothing has changed since then.";
  const lines = list.map((c) => `${SIGN[c.how]} ${c.what} ${c.what === "server" ? "" : c.name}${c.fields.length ? ` (${c.fields.join(", ")})` : ""}`);
  let text = "";
  for (const [n, l] of lines.entries()) {
    if (text.length + l.length > max) return `\`\`\`diff\n${text}\`\`\`and ${lines.length - n} more`;
    text += `${l.replaceAll("`", "'")}\n`;
  }
  return `\`\`\`diff\n${text}\`\`\``;
}

const pick = (s: SlashCommandSubcommandBuilder) => s.addIntegerOption((o) => o.setName("id").setDescription("The number shown in /backup list. Empty = the latest").setMinValue(1));
const KIND = { auto: "scheduled", live: "after a change", before: "before a big action", manual: "by hand" };

const backup: CommandDef = {
  data: new SlashCommandBuilder().setName("backup").setDescription("Save and restore roles, channels, permissions and emoji").setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => s.setName("create").setDescription("Make a backup now").addStringOption((o) => o.setName("note").setDescription("What it is for").setMaxLength(100)))
    .addSubcommand((s) => s.setName("list").setDescription("Show the backups"))
    .addSubcommand((s) => pick(s.setName("compare").setDescription("Show what changed since a backup")))
    .addSubcommand((s) => pick(s.setName("restore").setDescription("Put things back. Nothing is deleted.")).addBooleanOption((o) => o.setName("missing_only").setDescription("Only bring back what was deleted; leave changed things alone")))
    .addSubcommand((s) => s.setName("delete").setDescription("Delete a backup").addIntegerOption((o) => o.setName("id").setDescription("Its number").setRequired(true).setMinValue(1)))
    .addSubcommand((s) => pick(s.setName("export").setDescription("Download a backup, locked with a passphrase").addStringOption((o) => o.setName("passphrase").setDescription("Needed to open the file later. I don't keep it.").setMinLength(10).setMaxLength(200).setRequired(true))))
    .addSubcommand((s) =>
      s.setName("import").setDescription("Add a downloaded backup to the list")
        .addAttachmentOption((o) => o.setName("file").setDescription("The backup file").setRequired(true))
        .addStringOption((o) => o.setName("passphrase").setDescription("The one it was locked with").setRequired(true))) as SlashCommandBuilder,
  async run(i, bot) {
    need(i, "Administrator", "Administrator");
    const { store } = bot;
    const sub = i.options.getSubcommand();
    if (sub === "create") {
      const id = await saveBackup(bot, i.guild, "manual", i.options.getString("note") ?? "");
      return void (await i.editReply(`Backup ${id} saved. It holds roles, channels, permissions, emoji and who has which role. Messages aren't included.`));
    }
    if (sub === "list") {
      const list = store.backups(i.guildId).slice(0, 25);
      return void (await i.editReply(list.map((b) => `**${b.id}** ${time(Math.floor(b.createdAt / 1000), TimestampStyles.RelativeTime)}, ${KIND[b.kind]}${b.note ? `: ${b.note}` : ""}`).join("\n") || "No backups yet. Make one with /backup create."));
    }
    if (sub === "delete") {
      const id = i.options.getInteger("id", true);
      if (!store.deleteBackup(i.guildId, id)) throw new UserError(`There is no backup ${id}.`);
      return void (await i.editReply(`Backup ${id} deleted.`));
    }
    if (sub === "import") {
      const file = i.options.getAttachment("file", true);
      if (file.size > 8 * 1024 * 1024) throw new UserError("That file is too big to be a backup.");
      const res = await fetch(file.url, { signal: AbortSignal.timeout(20_000) });
      const parsed = snapshotSchema.safeParse(JSON.parse(openBackup(Buffer.from(await res.arrayBuffer()), i.options.getString("passphrase", true))));
      if (!parsed.success) throw new UserError("The file opened, but its contents aren't a valid backup.");
      const id = store.addBackup(i.guildId, "manual", `Imported: ${parsed.data.server.name}`.slice(0, 100), parsed.data);
      return void (await i.editReply(`Added as backup ${id}. Look at it with /backup compare before restoring.`));
    }
    const id = i.options.getInteger("id") ?? store.backups(i.guildId)[0]?.id;
    const snap = id === undefined ? null : store.backup(i.guildId, id);
    if (!snap) throw new UserError(id === undefined ? "There are no backups yet." : `There is no backup ${id}.`);
    if (sub === "export") {
      const file = new AttachmentBuilder(sealBackup(JSON.stringify(snap), i.options.getString("passphrase", true)), { name: `backup-${id}.ancile` });
      return void (await i.editReply({ content: "Keep the passphrase. Without it nobody can open this file, me included.", files: [file] }));
    }
    const changes = diffSnapshots(snap, await takeSnapshot(i.guild));
    if (sub === "compare") return void (await i.editReply(`Since backup ${id}:\n${describeChanges(changes)}`));

    const missingOnly = i.options.getBoolean("missing_only") ?? false;
    const todo = changes.filter((c) => c.how === "removed" || (!missingOnly && c.how === "changed"));
    if (!todo.length) return void (await i.editReply("Nothing to restore. Everything in that backup is still here."));
    const ok = await confirm(i, { content: `This puts back ${todo.length} thing(s) from backup ${id}. Things added since stay. Deleted messages can't come back.\n${describeChanges(todo, 1500)}` }, "Restore");
    if (!ok) return;
    await i.editReply({ content: "Restoring. This can take a few minutes.", components: [] });
    await saveBackup(bot, i.guild, "before", `Before restoring ${id}`);
    const r = await restore(bot, i.guild, snap, missingOnly ? new Set(todo.map((c) => c.id)) : undefined);
    // The reply can't be edited any more after 15 minutes, so a long restore reports to staff instead.
    await i.editReply(describeRestore(r)).catch(() => alertStaff(bot, i.guild, { embeds: [new EmbedBuilder().setTitle(`Restored backup ${id}`).setColor(BLUE).setDescription(describeRestore(r))] }));
  },
};

const verification: CommandDef = {
  data: new SlashCommandBuilder().setName("verification").setDescription("Make new members solve a picture code before they get in").setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) =>
      s.setName("post").setDescription("Post the verify button")
        .addChannelOption((o) => o.setName("channel").setDescription("Where new members can see it").addChannelTypes(ChannelType.GuildText).setRequired(true))
        .addRoleOption((o) => o.setName("role").setDescription("The role they get. Give it access to the rest of the server.").setRequired(true)))
    .addSubcommand((s) => s.setName("off").setDescription("Stop giving out the role")) as SlashCommandBuilder,
  async run(i, bot) {
    need(i, "ManageGuild", "Manage Server");
    if (i.options.getSubcommand() === "off") {
      bot.store.saveSettings(i.guildId, { verifyRoleId: null });
      return void (await i.editReply("Verification is off. Old buttons no longer work."));
    }
    const role = i.guild.roles.cache.get(i.options.getRole("role", true).id);
    const channel = i.options.getChannel("channel", true, [ChannelType.GuildText]);
    checkGiveable(i, role);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId("verify").setLabel("Verify").setStyle(ButtonStyle.Success));
    await channel.send({ embeds: [new EmbedBuilder().setTitle("Verify to get in").setDescription("Press the button and type the letters you see.").setColor(BLUE)], components: [row] });
    bot.store.saveSettings(i.guildId, { verifyRoleId: role!.id });
    await i.editReply(`Posted in <#${channel.id}>. People who pass get <@&${role!.id}>. Make sure @everyone can only see that channel.`);
  },
};

/** A role the bot hands out by itself must be harmless, below the bot, and below the person setting it up. */
export function checkGiveable(i: { guild: Command["guild"]; member: Command["member"] | null }, role: Role | undefined | null): asserts role is Role {
  if (!role || role.id === i.guild.id) throw new UserError("Pick a normal role.");
  if (role.managed) throw new UserError(`${role.name} belongs to a bot or to Discord, so nobody can hand it out.`);
  if (gainsDanger(0n, role.permissions.bitfield) || role.permissions.any(["ManageMessages", "ModerateMembers"])) throw new UserError(`${role.name} has staff permissions, so I won't hand it out to members.`);
  if (role.position >= i.guild.members.me!.roles.highest.position) throw new UserError(`${role.name} is level with or above my role, so I can't give it.`);
  if (i.member && i.guild.ownerId !== i.member.id && role.position >= i.member.roles.highest.position) throw new UserError(`${role.name} is level with or above your own role.`);
}

export const securityCommands: CommandDef[] = [security, backup, verification];
