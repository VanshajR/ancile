import { BOT_NEEDS, has, permissionLabel, type Access, type Capability } from "@ancile/core";
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits, RoleSelectMenuBuilder,
  type Guild, type GuildBasedChannel, type GuildMember, type MessageActionRowComponentBuilder, type Role,
} from "discord.js";
import { logAccess, needAdmin } from "./access.ts";
import { BLUE, GREEN } from "./alerts.ts";
import type { Press } from "./commands/types.ts";
import { errorText, inOrder, UserError, type Bot } from "./context.ts";
import { factsOf } from "./discord.ts";

// The setup card: posted once when the bot joins, and shown by /setup. It asks who the staff are and offers to make what is missing.

const P = PermissionFlagsBits;
const LEVELS = [
  { id: "helper", name: "Helper" },
  { id: "mod", name: "Mod" },
  { id: "senior", name: "Senior mod" },
];
/** Everyday things start at Helper and the rest at the top level; these are the ones in between. */
const MOD_MAY: Capability[] = ["kick", "ban", "quarantine", "channels", "appeals", "ai.ask"];

const everydayStaff = P.ManageMessages | P.ModerateMembers | P.KickMembers | P.BanMembers | P.ManageGuild;
/** Roles that moderate. Administrators need no level: they may do everything anyway. */
const staffRoles = (g: Guild): Role[] =>
  [...g.roles.cache.values()].filter((r) => r.id !== g.id && !r.managed && !r.permissions.has(P.Administrator) && (r.permissions.bitfield & everydayStaff) !== 0n).sort((x, y) => y.position - x.position);

/** A first guess from what each role may do in Discord. It has no effect until someone turns levels on. */
export function guessLevels(g: Guild): Pick<Access, "levels" | "grants"> {
  const at = (r: Role) => (r.permissions.has(P.ManageGuild) ? "senior" : r.permissions.any([P.KickMembers, P.BanMembers]) ? "mod" : "helper");
  const roles = staffRoles(g);
  return {
    levels: LEVELS.map((l) => ({ ...l, roleIds: roles.filter((r) => at(r) === l.id).map((r) => r.id).slice(0, 25), aiPerDay: 0 })),
    grants: Object.fromEntries(MOD_MAY.map((c) => [c, "mod"])),
  };
}

const quarantineRole = (bot: Bot, g: Guild): Role | null => g.roles.cache.get(bot.store.settings(g.id).quarantineRoleId ?? "") ?? null;

export function setupCard(bot: Bot, g: Guild) {
  let s = bot.store.settings(g.id);
  if (!s.access.levels.length) s = bot.store.saveSettings(g.id, { access: { ...s.access, ...guessLevels(g) } });
  const { access } = s;
  const me = g.members.me!;
  const missing = BOT_NEEDS.filter((p) => !has(factsOf(me), p)).map(permissionLabel);
  const above = staffRoles(g).filter((r) => r.position >= me.roles.highest.position);
  const left = staffRoles(g).filter((r) => !access.levels.some((l) => l.roleIds.includes(r.id)));
  const list = (roles: string[]) => (roles.length ? roles.slice(0, 15).map((r) => `<@&${r}>`).join(" ") : "nobody yet");
  const channel = (id: string | null) => (id && g.channels.cache.has(id) ? `<#${id}>` : "not made: I need Manage Channels");
  const q = quarantineRole(bot, g);

  const e = new EmbedBuilder().setTitle("Set up Ancile").setColor(access.enabled && q ? GREEN : BLUE)
    .setDescription("Only the owner and administrators can use this card. `/setup` shows it again at any time.")
    .addFields(
      { name: "1. Channels", value: `What was done: ${channel(s.logChannelId)}\nWhat staff should look at: ${channel(s.alertChannelId)}\nTo use others: \`/setup log_channel alert_channel\`` },
      {
        name: `2. Who are your staff? Levels are ${access.enabled ? "on" : "off"}`,
        value: [
          ...access.levels.map((l) => `**${l.name}**: ${list(l.roleIds)}`),
          "I filled this in from your roles' permissions. Change it below, then turn levels on. Each level can do what the ones before it can, and never more than Discord allows. `/access` changes the details.",
          ...(left.length ? [`In no level: ${list(left.map((r) => r.id))}. While levels are on, they can't use me as staff.`] : []),
        ].join("\n").slice(0, 1024),
      },
      { name: "3. Quarantine role", value: q ? `<@&${q.id}> hides every channel from people in quarantine.` : "Not made. Without it, people in quarantine lose their roles and can't write, but still see what everyone sees. The button makes the role and hides all channels from it." },
    );
  const fix = [missing.length ? `I'm missing: ${missing.join(", ")}.` : "", above.length ? `Drag my role above ${list(above.map((r) => r.id))} in Server Settings > Roles, or I can't act on them.` : ""].filter(Boolean);
  if (fix.length) e.addFields({ name: "Fix these", value: fix.join("\n").slice(0, 1024) });

  const row = (...c: MessageActionRowComponentBuilder[]) => new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...c);
  return {
    embeds: [e],
    // A message has room for five rows. Servers with more levels change the rest with /access.
    components: [
      ...access.levels.slice(0, 4).map((l) => row(new RoleSelectMenuBuilder().setCustomId(`setup-level:${l.id}`).setPlaceholder(`${l.name}: pick roles`).setMinValues(0).setMaxValues(25).setDefaultRoles(l.roleIds.filter((r) => g.roles.cache.has(r))))),
      row(
        new ButtonBuilder().setCustomId(`setup-levels:${access.enabled ? "off" : "on"}`).setLabel(access.enabled ? "Turn levels off" : "Turn levels on").setStyle(access.enabled ? ButtonStyle.Secondary : ButtonStyle.Success),
        new ButtonBuilder().setCustomId("setup-quarantine").setLabel(q ? "Hide channels again" : "Make quarantine role").setStyle(q ? ButtonStyle.Secondary : ButtonStyle.Primary),
      ),
    ],
  };
}

/** Asks once per server, in the staff channel. Never by DM. Tried again every hour until there is a channel to ask in. */
export async function askSetup(bot: Bot, g: Guild): Promise<void> {
  const s = bot.store.settings(g.id);
  if (s.setupAsked) return;
  const channel = g.channels.cache.get(s.alertChannelId ?? "") ?? g.channels.cache.get(s.logChannelId ?? "");
  if (!channel?.isTextBased()) return;
  await channel.send({ ...setupCard(bot, g), content: `<@${g.ownerId}> Thanks for adding me. Three things to look at:`, allowedMentions: { users: [g.ownerId] } });
  bot.store.saveSettings(g.id, { setupAsked: true });
}

export function setLevelRoles(bot: Bot, g: Guild, levelId: string, roleIds: string[]): string {
  const a = structuredClone(bot.store.settings(g.id).access);
  const level = a.levels.find((l) => l.id === levelId);
  if (!level) throw new UserError("That level is gone. Use /setup for a fresh card.");
  if (roleIds.includes(g.id)) throw new UserError("@everyone can't be a staff level.");
  if (roleIds.some((r) => g.roles.cache.get(r)?.managed)) throw new UserError("A bot's own role can't be a staff level.");
  // A role is in one level only: the one picked last.
  for (const l of a.levels) l.roleIds = l.roleIds.filter((r) => !roleIds.includes(r));
  level.roleIds = roleIds;
  bot.store.saveSettings(g.id, { access: a });
  return `set level ${level.name}: ${roleIds.map((r) => `<@&${r}>`).join(" ") || "nobody"}`;
}

export function switchLevels(bot: Bot, g: Guild, on: boolean): string {
  const { access } = bot.store.settings(g.id);
  if (on && !access.levels.some((l) => l.roleIds.length)) throw new UserError("Pick the roles of at least one level first, or all staff would lose access.");
  bot.store.saveSettings(g.id, { access: { ...access, enabled: on } });
  return `turned staff levels ${on ? "on" : "off"}`;
}

const hides = (c: GuildBasedChannel, roleId: string) => c.isThread() || Boolean(c.permissionOverwrites.cache.get(roleId)?.deny.has("ViewChannel"));

/** For channels made later. */
export async function hideFromQuarantine(bot: Bot, c: GuildBasedChannel): Promise<void> {
  const role = quarantineRole(bot, c.guild);
  if (role && !c.isThread() && !hides(c, role.id)) await c.permissionOverwrites.edit(role.id, { ViewChannel: false }, { reason: "Ancile: hidden from quarantine" });
}

/** Makes the role once, then hides every channel from it. Pressing again covers channels that were missed. */
export const makeQuarantine = (bot: Bot, g: Guild): Promise<string> => inOrder(`quarantine-role:${g.id}`, async () => {
  const me = g.members.me!;
  if (!me.permissions.has(P.ManageRoles)) throw new UserError("I need the Manage Roles / Permissions permission for that.");
  let role = quarantineRole(bot, g);
  if (!role) {
    role = await g.roles.create({ name: "Quarantined", permissions: 0n, reason: "Ancile: setup" });
    bot.store.saveSettings(g.id, { quarantineRoleId: role.id });
  }
  let failed = 0;
  let hidden = 0;
  for (const c of g.channels.cache.values()) {
    if (hides(c, role.id)) continue;
    await hideFromQuarantine(bot, c).then(() => hidden++, (e) => {
      failed++;
      console.error(`Couldn't hide channel ${c.id} from quarantine:`, errorText(e));
    });
  }
  return `made the quarantine role <@&${role.id}> and hid ${hidden} channel(s) from it${failed ? `. ${failed} channel(s) failed: I can't change those` : ""}`;
});

/** One press on the card: rights, the work, a line in the log, a fresh card. */
export async function onSetup(i: Press, bot: Bot, work: (g: Guild) => string | Promise<string>): Promise<void> {
  if (!i.inCachedGuild() || i.isModalSubmit()) return;
  const m: GuildMember = i.member;
  needAdmin(m);
  await i.deferUpdate();
  const said = await work(m.guild);
  await logAccess(bot, m.guild, `<@${m.id}> ${said}.`);
  await i.editReply(setupCard(bot, m.guild));
}
