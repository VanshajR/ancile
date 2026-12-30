import { plan, type Lookup, type Step } from "@ancile/ai";
import { check } from "./access.ts";
import type { Capability } from "@ancile/core";
import { checkChannelAction, DANGEROUS_BITS, diffSnapshots, gainsDanger, has, MAX_TIMEOUT_MS, parseDuration, permissionLabel, type MemberAction, type PermissionName } from "@ancile/core";
import {
  ActionRowBuilder, AuditLogEvent, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, escapeMarkdown, PermissionFlagsBits,
  type Guild, type GuildBasedChannel, type GuildMember, type GuildTextBasedChannel, type Message, type OverwriteData, type Role,
} from "discord.js";
import { z } from "zod";
import { pastTense } from "./actions.ts";
import { AMBER, GREEN } from "./alerts.ts";
import { restore, saveBackup, takeSnapshot } from "./backup.ts";
import { confirm } from "./confirm.ts";
import { errorText, UserError, type Bot } from "./context.ts";
import { caseTitle, factsOf, findMember } from "./discord.ts";
import { canLock, lockChannel, unlockChannel } from "./locks.ts";
import { menuSchema, postMenu } from "./menus.ts";
import { moderate } from "./moderate.ts";
import { deleteMessages, noteAct } from "./security.ts";

const id = z.string().regex(/^\d{5,20}$/);
const users = z.array(id).min(1).max(50);
const reason = z.string().max(300).default("");
const permission = z.enum(Object.keys(PermissionFlagsBits).filter((p) => p !== "Administrator") as [PermissionName, ...PermissionName[]]);

export interface Run {
  bot: Bot;
  guild: Guild;
  staff: GuildMember;
  /** The original sentence, for the audit log. */
  request: string;
  /** Pressing Undo: roles the request took may be given back, listed or not. */
  undo?: boolean;
}

interface Action<A extends z.ZodType = z.ZodType> {
  about: string;
  args: A;
  /** How many people or messages it touches. */
  size?(a: z.output<A>): number;
  /** Needs a yes, however small. */
  grave: boolean | ((a: z.output<A>, g: Guild) => boolean);
  /** Why this staff member can't do it, or null. Must not depend on what the model said about rights. */
  refuse(r: Run, a: z.output<A>): Promise<string | null> | string | null;
  /** Written by code, so the preview shows what will really happen and not what the model claims. */
  describe(a: z.output<A>, g: Guild): string;
  run(r: Run, a: z.output<A>): Promise<{ done: string; undo?: Step[] }>;
}
const action = <A extends z.ZodType>(a: Action<A>): Action => a as unknown as Action;

const lacks = (r: Run, p: PermissionName) => (has(factsOf(r.staff), p) ? null : `You need the ${permissionLabel(p)} permission for that.`);
const channelOf = (g: Guild, x: string): GuildBasedChannel | undefined => g.channels.cache.get(x);
const name = (g: Guild, x: string) => (g.channels.cache.has(x) ? `<#${x}>` : `\`${x}\``);
const people = (list: string[]) => `${list.slice(0, 20).map((u) => `<@${u}>`).join(" ")}${list.length > 20 ? ` and ${list.length - 20} more` : ""}`;

function roleTrouble(r: Run, roleId: string): string | null {
  const role = r.guild.roles.cache.get(roleId);
  if (!role || role.id === r.guild.id) return "I can't find that role.";
  if (role.managed) return `${role.name} belongs to a bot or to Discord.`;
  if (r.guild.ownerId !== r.staff.id && role.position >= r.staff.roles.highest.position) return `${role.name} is level with or above your highest role.`;
  if (role.position >= r.guild.members.me!.roles.highest.position) return `${role.name} is level with or above my role.`;
  return null;
}
const inChannel = (r: Run, channelId: string, p: PermissionName): string | null => {
  const c = channelOf(r.guild, channelId);
  // A channel they can't see is treated like one that doesn't exist.
  if (!c || !c.permissionsFor(r.staff).has("ViewChannel")) return "I can't find that channel.";
  return has(factsOf(r.staff, c.permissionsFor(r.staff)), p) ? null : `You need the ${permissionLabel(p)} permission in <#${c.id}>.`;
};

function onPeople<K extends MemberAction["kind"]>(kind: K, about: string, grave: boolean, make: (length: string | undefined) => MemberAction | string, undo?: "untimeout" | "unban" | "release") {
  const args = z.object({ users, reason, length: z.string().max(30).optional() });
  return action({
    about, args, grave,
    size: (a) => a.users.length,
    refuse: (_r, a) => {
      const m = make(a.length);
      return typeof m === "string" ? m : null;
    },
    describe: (a) => `**${kind[0]!.toUpperCase()}${kind.slice(1)}**${a.length ? ` for ${a.length}` : ""}: ${people(a.users)}${a.reason ? `\nReason: ${escapeMarkdown(a.reason)}` : ""}`,
    async run(r, a) {
      const act = make(a.length) as MemberAction;
      const ok: string[] = [];
      const no: string[] = [];
      for (const u of a.users) {
        // Each person is checked on their own: rank, owner, self.
        const out = await moderate(r.bot, r.guild, { by: r.staff, targetId: u, action: act, reason: a.reason || `Asked for: ${r.request.slice(0, 300)}` }).catch((e) => ({ ok: false as const, why: errorText(e) }));
        if (out.ok) ok.push(u);
        else no.push(`<@${u}>: ${out.why}`);
      }
      return {
        done: [ok.length ? `${people(ok)} ${pastTense(kind)}.` : "", no.length ? `Not done for ${no.slice(0, 10).join("; ")}` : ""].filter(Boolean).join("\n"),
        ...(undo && ok.length && { undo: [{ name: undo, args: { users: ok, reason: "Undone" } }] }),
      };
    },
  });
}

const timeLength = (max: number | null) => (length: string | undefined): number | string => {
  const ms = length ? parseDuration(length) : null;
  if (ms === null) return "I need a length such as 30m, 12h or 7d.";
  return max && ms > max ? "A timeout can last at most 28 days." : ms;
};

const access = z.enum(["allow", "deny", "reset"]);
const SWITCH = { allow: true, deny: false, reset: null } as const;

export const ACTIONS: Record<string, Action> = {
  warn: onPeople("warn", "Warn people. They get a DM.", false, () => ({ kind: "warn" })),
  timeout: onPeople("timeout", 'Stop people from talking. Needs "length" like 30m, 12h, 7d.', false, (l) => {
    const ms = timeLength(MAX_TIMEOUT_MS)(l);
    return typeof ms === "string" ? ms : { kind: "timeout", ms };
  }, "untimeout"),
  untimeout: onPeople("untimeout", "End timeouts.", false, () => ({ kind: "untimeout" })),
  kick: onPeople("kick", "Remove people; they can join again.", true, () => ({ kind: "kick" })),
  ban: onPeople("ban", 'Ban people. With "length" it ends by itself.', true, (l) => {
    if (!l) return { kind: "ban", ms: null, deleteSeconds: 0 };
    const ms = timeLength(null)(l);
    return typeof ms === "string" ? ms : { kind: "ban", ms, deleteSeconds: 0 };
  }, "unban"),
  unban: onPeople("unban", "Lift bans.", true, () => ({ kind: "unban" })),
  quarantine: onPeople("quarantine", "Take all roles and time out, reversible.", true, () => ({ kind: "quarantine" }), "release"),
  release: onPeople("release", "End quarantines and give roles back.", true, () => ({ kind: "release" })),

  delete_messages: action({
    about: "Delete messages found with find_messages.",
    args: z.object({ messages: z.array(z.object({ channel: id, id })).min(1).max(200) }),
    grave: true,
    size: (a) => a.messages.length,
    refuse: (r, a) => {
      for (const c of new Set(a.messages.map((m) => m.channel))) {
        const no = inChannel(r, c, "ManageMessages");
        if (no) return no;
      }
      return null;
    },
    describe: (a, g) => `**Delete ${a.messages.length} message(s)** in ${[...new Set(a.messages.map((m) => m.channel))].map((c) => name(g, c)).join(" ")}. This can't be undone.`,
    run: async (r, a) => ({ done: `${await deleteMessages(r.guild, a.messages.map((m) => ({ id: m.id, channelId: m.channel })))} of ${a.messages.length} message(s) deleted.` }),
  }),

  slowmode: action({
    about: "Set the wait between messages in a channel, 0 to 21600 seconds.",
    args: z.object({ channel: id, seconds: z.number().int().min(0).max(21_600) }),
    grave: false,
    refuse: (r, a) => inChannel(r, a.channel, "ManageChannels") ?? (channelOf(r.guild, a.channel)?.isTextBased() ? null : "That isn't a text channel."),
    describe: (a, g) => `**Slow mode** in ${name(g, a.channel)}: ${a.seconds} seconds`,
    async run(r, a) {
      const c = channelOf(r.guild, a.channel) as GuildTextBasedChannel;
      const old = c.rateLimitPerUser ?? 0;
      await c.setRateLimitPerUser(a.seconds, audit(r));
      return { done: `Slow mode in <#${c.id}> is ${a.seconds} seconds.`, undo: [{ name: "slowmode", args: { channel: c.id, seconds: old } }] };
    },
  }),
  lock: lockAction(true),
  unlock: lockAction(false),

  create_channel: action({
    about: 'Make a channel or category. "only" = ids of the only roles that can see it. "read_only" = members can read but not post; "writers" = roles that can post anyway.',
    args: z.object({ name: z.string().min(1).max(100), type: z.enum(["text", "voice", "category", "forum", "announcement"]).default("text"), parent: id.optional(), topic: z.string().max(1024).optional(), only: z.array(id).max(20).default([]), read_only: z.boolean().default(false), writers: z.array(id).max(20).default([]) }),
    grave: false,
    refuse: (r, a) => {
      const rights = a.only.length || a.read_only || a.writers.length;
      if ([...a.only, ...a.writers].some((x) => !r.guild.roles.cache.has(x))) return "I can't find one of those roles.";
      if (a.parent && channelOf(r.guild, a.parent)?.type !== ChannelType.GuildCategory) return "I can't find that category.";
      return (a.parent ? inChannel(r, a.parent, "ManageChannels") : lacks(r, "ManageChannels")) ?? (rights ? lacks(r, "ManageRoles") : null);
    },
    describe: (a, g) => `**New ${a.type} channel** "${escapeMarkdown(a.name)}"${a.parent ? ` in ${name(g, a.parent)}` : ""}${a.only.length ? `, only visible to ${a.only.map((x) => `<@&${x}>`).join(" ")}` : ""}${a.read_only ? ", read only" : ""}${a.writers.length ? `, ${a.writers.map((x) => `<@&${x}>`).join(" ")} can post` : ""}`,
    async run(r, a) {
      const type = { text: ChannelType.GuildText, voice: ChannelType.GuildVoice, category: ChannelType.GuildCategory, forum: ChannelType.GuildForum, announcement: ChannelType.GuildAnnouncement }[a.type] as ChannelType.GuildText;
      const rules = new Map<string, { allow: bigint; deny: bigint }>();
      const set = (who: string, side: "allow" | "deny", bits: bigint) => {
        const o = rules.get(who) ?? { allow: 0n, deny: 0n };
        o[side] |= bits;
        rules.set(who, o);
      };
      const P = PermissionFlagsBits;
      if (a.only.length) set(r.guild.id, "deny", P.ViewChannel);
      for (const x of a.only) set(x, "allow", P.ViewChannel);
      if (a.read_only) set(r.guild.id, "deny", P.SendMessages);
      for (const x of a.writers) set(x, "allow", P.ViewChannel | P.SendMessages);
      // Otherwise I would lock myself out and couldn't undo it.
      if (a.only.length || a.read_only) set(r.guild.members.me!.id, "allow", P.ViewChannel | P.SendMessages);
      const permissionOverwrites = [...rules].map(([who, o]) => ({ id: who, ...o }) as OverwriteData);
      const c = await r.guild.channels.create({ name: a.name, type, ...(a.parent && { parent: a.parent }), ...(a.topic && { topic: a.topic }), ...(permissionOverwrites.length && { permissionOverwrites }), reason: audit(r) });
      noteAct(r.bot, r.guild, r.staff.id, "channelCreate", c.id);
      return { done: `Made <#${c.id}>.`, undo: [{ name: "delete_channel", args: { channel: c.id } }] };
    },
  }),
  edit_channel: action({
    about: "Change a channel's name, topic, adult mark or category.",
    args: z.object({ channel: id, name: z.string().min(1).max(100).optional(), topic: z.string().max(1024).optional(), adult: z.boolean().optional(), parent: id.nullable().optional() }),
    grave: false,
    refuse: (r, a) => inChannel(r, a.channel, "ManageChannels") ?? (a.parent ? inChannel(r, a.parent, "ManageChannels") : null),
    describe: (a, g) => `**Change** ${name(g, a.channel)}: ${[a.name && `name "${escapeMarkdown(a.name)}"`, a.topic !== undefined && `topic "${escapeMarkdown(a.topic)}"`, a.adult !== undefined && `adult: ${a.adult ? "yes" : "no"}`, a.parent !== undefined && `category ${a.parent ? name(g, a.parent) : "none"}`].filter(Boolean).join(", ")}`,
    async run(r, a) {
      const c = channelOf(r.guild, a.channel)!;
      if (c.isThread()) throw new UserError("Threads can't be changed with this.");
      const old = { channel: c.id, ...(a.name && { name: c.name }), ...(a.topic !== undefined && "topic" in c && { topic: c.topic ?? "" }), ...(a.adult !== undefined && "nsfw" in c && { adult: c.nsfw }), ...(a.parent !== undefined && { parent: c.parentId }) };
      await (c as { edit(o: object): Promise<unknown> }).edit({ ...(a.name && { name: a.name }), ...(a.topic !== undefined && { topic: a.topic }), ...(a.adult !== undefined && { nsfw: a.adult }), ...(a.parent !== undefined && { parent: a.parent, lockPermissions: false }), reason: audit(r) });
      return { done: `Changed <#${c.id}>.`, undo: [{ name: "edit_channel", args: old }] };
    },
  }),
  delete_channel: action({
    about: "Delete a channel.",
    args: z.object({ channel: id }),
    grave: true,
    refuse: (r, a) => inChannel(r, a.channel, "ManageChannels"),
    describe: (a, g) => `**Delete the channel** ${name(g, a.channel)} (${escapeMarkdown(channelOf(g, a.channel)?.name ?? "?")}). Its messages can't come back.`,
    async run(r, a) {
      const c = channelOf(r.guild, a.channel)!;
      await saveBackup(r.bot, r.guild, "before", `Before deleting #${c.name}`.slice(0, 100));
      await r.guild.channels.delete(c.id, audit(r));
      noteAct(r.bot, r.guild, r.staff.id, "channelDelete", c.id);
      return { done: `Deleted #${escapeMarkdown(c.name)}.`, undo: [{ name: "restore", args: { ids: [c.id] } }] };
    },
  }),
  channel_access: action({
    about: 'Set whether a role can see or post in a channel. Use the server id as role for everyone. "reset" = no rule here.',
    args: z.object({ channel: id, role: id, view: access.optional(), send: access.optional() }),
    grave: true,
    refuse: (r, a) => inChannel(r, a.channel, "ManageRoles") ?? (channelOf(r.guild, a.channel)?.isThread() ? "Threads have no rights of their own." : a.role === r.guild.id ? null : r.guild.roles.cache.has(a.role) ? null : "I can't find that role."),
    describe: (a, g) => `**Access** to ${name(g, a.channel)} for ${a.role === g.id ? "@everyone" : `<@&${a.role}>`}: ${[a.view && `see: ${a.view}`, a.send && `post: ${a.send}`].filter(Boolean).join(", ")}`,
    async run(r, a) {
      const c = channelOf(r.guild, a.channel)!;
      if (c.isThread()) throw new UserError("Threads have no rights of their own.");
      const o = c.permissionOverwrites.cache.get(a.role);
      const was = (p: PermissionName) => (o?.allow.has(p) ? "allow" : o?.deny.has(p) ? "deny" : "reset");
      const undo = { channel: c.id, role: a.role, ...(a.view && { view: was("ViewChannel") }), ...(a.send && { send: was("SendMessages") }) };
      await c.permissionOverwrites.edit(a.role, { ...(a.view && { ViewChannel: SWITCH[a.view] }), ...(a.send && { SendMessages: SWITCH[a.send] }) }, { reason: audit(r) });
      return { done: `Access to <#${c.id}> changed.`, undo: [{ name: "channel_access", args: undo }] };
    },
  }),

  create_role: action({
    about: 'Make a role without permissions. "color" is like "#ff8800".',
    args: z.object({ name: z.string().min(1).max(100), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), hoist: z.boolean().default(false), mentionable: z.boolean().default(false) }),
    grave: false,
    refuse: (r) => lacks(r, "ManageRoles"),
    describe: (a) => `**New role** "${escapeMarkdown(a.name)}"${a.color ? ` ${a.color}` : ""}, without permissions`,
    async run(r, a) {
      const role = await r.guild.roles.create({ name: a.name, permissions: 0n, hoist: a.hoist, mentionable: a.mentionable, ...(a.color && { colors: { primaryColor: Number.parseInt(a.color.slice(1), 16) } }), reason: audit(r) });
      noteAct(r.bot, r.guild, r.staff.id, "roleCreate", role.id);
      return { done: `Made <@&${role.id}>.`, undo: [{ name: "delete_role", args: { role: role.id } }] };
    },
  }),
  delete_role: action({
    about: "Delete a role.",
    args: z.object({ role: id }),
    grave: true,
    refuse: (r, a) => lacks(r, "ManageRoles") ?? roleTrouble(r, a.role),
    describe: (a, g) => `**Delete the role** <@&${a.role}>, which ${g.roles.cache.get(a.role)?.members.size ?? 0} member(s) have`,
    async run(r, a) {
      const role = r.guild.roles.cache.get(a.role)!;
      await saveBackup(r.bot, r.guild, "before", `Before deleting role ${role.name}`.slice(0, 100));
      await role.delete(audit(r));
      noteAct(r.bot, r.guild, r.staff.id, "roleDelete", role.id);
      return { done: `Deleted the role ${escapeMarkdown(role.name)}.`, undo: [{ name: "restore", args: { ids: [role.id] } }] };
    },
  }),
  role_permissions: action({
    about: "Give permissions to a role or take them away, server-wide. Administrator is not possible.",
    args: z.object({ role: id, add: z.array(permission).max(30).default([]), remove: z.array(permission).max(30).default([]) }),
    grave: true,
    refuse: (r, a) => {
      const everyone = a.role === r.guild.id;
      const no = lacks(r, "ManageRoles") ?? (everyone ? null : roleTrouble(r, a.role));
      if (no) return no;
      const beyond = a.add.filter((p) => !has(factsOf(r.staff), p));
      if (beyond.length) return `You can't give permissions you don't have yourself: ${beyond.map(permissionLabel).join(", ")}.`;
      const mine = a.add.filter((p) => !has(factsOf(r.guild.members.me!), p));
      return mine.length ? `I can't give permissions I don't have: ${mine.map(permissionLabel).join(", ")}.` : null;
    },
    describe: (a, g) => `**Permissions** of ${a.role === g.id ? "@everyone" : `<@&${a.role}>`}: ${[a.add.length && `add ${a.add.map(permissionLabel).join(", ")}`, a.remove.length && `remove ${a.remove.map(permissionLabel).join(", ")}`].filter(Boolean).join("; ")}`,
    async run(r, a) {
      const role = r.guild.roles.cache.get(a.role)!;
      const added = a.add.filter((p) => !role.permissions.has(p, false));
      const removed = a.remove.filter((p) => role.permissions.has(p, false));
      const before = role.permissions.bitfield;
      const after = role.permissions.add(added).remove(removed);
      await role.setPermissions(after, audit(r));
      if (gainsDanger(before, after.bitfield)) noteAct(r.bot, r.guild, r.staff.id, role.id === r.guild.id ? "everyoneGrant" : "dangerousGrant", role.id, String(before));
      return { done: `Permissions of <@&${role.id}> changed.`, undo: [{ name: "role_permissions", args: { role: role.id, add: removed, remove: added } }] };
    },
  }),
  give_role: roleAction(true),
  take_role: roleAction(false),

  send_message: action({
    about: "Post a message as the bot. It can't ping anyone.",
    args: z.object({ channel: id, text: z.string().min(1).max(2000) }),
    grave: true,
    refuse: (r, a) => inChannel(r, a.channel, "SendMessages") ?? lacks(r, "ManageMessages") ?? (channelOf(r.guild, a.channel)?.isTextBased() ? null : "That isn't a text channel."),
    describe: (a, g) => `**Post** in ${name(g, a.channel)}:\n>>> ${a.text.slice(0, 700)}`,
    async run(r, a) {
      const m = await (channelOf(r.guild, a.channel) as GuildTextBasedChannel).send({ content: a.text });
      return { done: `Posted: ${m.url}`, undo: [{ name: "delete_messages", args: { messages: [{ channel: a.channel, id: m.id }] } }] };
    },
  }),
  role_menu: action({
    about: 'Post a menu where members pick their own roles. "max" 1 = only one at a time, 0 = any number. "style": buttons, menu or reactions (then every item needs an emoji).',
    args: z.object({ channel: id, menu: menuSchema }),
    grave: true,
    refuse: (r, a) => inChannel(r, a.channel, "SendMessages") ?? lacks(r, "ManageRoles") ?? (channelOf(r.guild, a.channel)?.isTextBased() ? null : "That isn't a text channel.") ?? menuTrouble(r, a.menu),
    describe: (a, g) => `**Role menu** in ${name(g, a.channel)}: "${escapeMarkdown(a.menu.title)}" with ${a.menu.items.map((x) => `<@&${x.roleId}>`).join(" ")}`,
    async run(r, a) {
      const m = await postMenu(r.bot, channelOf(r.guild, a.channel) as GuildTextBasedChannel, r.staff, a.menu);
      return { done: `Posted: ${m.url}`, undo: [{ name: "delete_messages", args: { messages: [{ channel: a.channel, id: m.id }] } }] };
    },
  }),
  restore: action({
    about: "Bring back deleted channels, roles or emoji from backups, by the ids shown in recent_changes or audit_log.",
    args: z.object({ ids: z.array(id).min(1).max(50) }),
    grave: true,
    size: (a) => a.ids.length,
    refuse: (r) => lacks(r, "Administrator"),
    describe: (a) => `**Bring back ${a.ids.length} deleted item(s)** from backups. Messages can't come back.`,
    async run(r, a) {
      const left = new Set(a.ids);
      const done: string[] = [];
      const problems: string[] = [];
      for (const b of r.bot.store.backups(r.guild.id)) {
        const snap = r.bot.store.backup(r.guild.id, b.id);
        const here = new Set([...(snap?.channels ?? []), ...(snap?.roles ?? []), ...(snap?.emojis ?? [])].map((x) => x.id).filter((x) => left.has(x)));
        if (!snap || !here.size) continue;
        const out = await restore(r.bot, r.guild, snap, here);
        done.push(...out.done);
        problems.push(...out.problems);
        for (const x of here) left.delete(x);
        if (!left.size) break;
      }
      if (left.size) problems.push(`${left.size} item(s) are in no backup.`);
      return { done: [done.length ? `Brought back: ${done.join(", ")}.` : "", problems.join("\n")].filter(Boolean).join("\n") };
    },
  }),
};

function lockAction(on: boolean) {
  return action({
    about: on ? "Stop members from posting in a channel." : "Open a channel that was locked.",
    args: z.object({ channel: id }),
    grave: false,
    refuse: (r, a) => {
      const c = channelOf(r.guild, a.channel);
      if (!canLock(c) || !c.permissionsFor(r.staff).has("ViewChannel")) return "I can't find that channel.";
      const me = r.guild.members.me!;
      const v = checkChannelAction(on ? "lock" : "unlock", factsOf(r.staff, c.permissionsFor(r.staff)), factsOf(me, c.permissionsFor(me)));
      return v.ok ? null : v.why;
    },
    describe: (a, g) => `**${on ? "Lock" : "Unlock"}** ${name(g, a.channel)}`,
    async run(r, a) {
      const c = channelOf(r.guild, a.channel);
      if (!canLock(c)) throw new UserError("That channel can't be locked.");
      const changed = await (on ? lockChannel : unlockChannel)(r.bot, c, audit(r));
      if (!changed) return { done: on ? `<#${c.id}> was locked already.` : `I didn't lock <#${c.id}>, so I left it alone.` };
      return { done: `<#${c.id}> is ${on ? "locked" : "open"}.`, undo: [{ name: on ? "unlock" : "lock", args: a }] };
    },
  });
}

const strong = (g: Guild, roleId: string) => ((g.roles.cache.get(roleId)?.permissions.bitfield ?? 0n) & DANGEROUS_BITS) !== 0n;
const staffRole = (role: Role) => gainsDanger(0n, role.permissions.bitfield) || role.permissions.any(["ManageMessages", "ModerateMembers"]);

/**
 * A request can't make anyone more powerful: it gives only the roles the server listed for it (/ai roles), and never one with
 * staff permissions, even if listed. Checked by code, so no message the model read can talk it round.
 */
function giveTrouble(r: Run, roleId: string): string | null {
  const role = r.guild.roles.cache.get(roleId)!;
  if (role.permissions.has("Administrator", false)) return "I don't hand out Administrator. Do that by hand.";
  if (r.undo) return null;
  if (staffRole(role)) return `${role.name} has staff permissions, so I won't give it. Do that by hand.`;
  if (!r.bot.store.settings(r.guild.id).ai.giveRoleIds.includes(role.id)) return `I only give roles listed with /ai roles, and ${role.name} isn't one. Give it by hand, or add it there.`;
  return null;
}

/** A role menu lets members give themselves roles, so it may only offer harmless ones, and never the verification role. */
function menuTrouble(r: Run, menu: { items: { roleId: string }[] }): string | null {
  const verify = r.bot.store.settings(r.guild.id).verifyRoleId;
  for (const i of menu.items) {
    const role = r.guild.roles.cache.get(i.roleId);
    if (!role || role.id === r.guild.id) return "I can't find one of those roles.";
    if (role.id === verify) return `${role.name} is the verification role, so it can't go in a role menu.`;
    if (role.managed) return `${role.name} belongs to a bot or to Discord.`;
    if (staffRole(role)) return `${role.name} has staff permissions, so it can't go in a role menu.`;
  }
  return null;
}

function roleAction(give: boolean) {
  return action({
    about: give ? "Give a role to people. Only roles marked may_give in the roles look-up." : "Take a role from people.",
    args: z.object({ role: id, users }),
    grave: (a, g) => strong(g, a.role),
    size: (a) => a.users.length,
    refuse: (r, a) => lacks(r, "ManageRoles") ?? roleTrouble(r, a.role) ?? (give ? giveTrouble(r, a.role) : null),
    describe: (a) => `**${give ? "Give" : "Take"}** <@&${a.role}> ${give ? "to" : "from"} ${people(a.users)}`,
    async run(r, a) {
      const ok: string[] = [];
      for (const u of a.users) {
        const m = await findMember(r.guild, u);
        if (!m || m.roles.cache.has(a.role) === give) continue;
        await (give ? m.roles.add(a.role, audit(r)) : m.roles.remove(a.role, audit(r)));
        ok.push(u);
      }
      if (give && strong(r.guild, a.role)) for (const u of ok) noteAct(r.bot, r.guild, r.staff.id, "dangerousGrant", u, `role:${a.role}`);
      if (!ok.length) return { done: "Nobody needed changing." };
      return { done: `<@&${a.role}> ${give ? "given to" : "taken from"} ${people(ok)}.`, undo: [{ name: give ? "take_role" : "give_role", args: { role: a.role, users: ok } }] };
    },
  });
}

const audit = (r: Run) => `Ancile, asked by ${r.staff.user.username}: ${r.request}`.replace(/\s+/g, " ").slice(0, 512);

// --- Looking things up ---

const MAX_SCAN = 3000;

function lookups(r: Run, seen: { messages: boolean }): Lookup[] {
  const { guild, staff, bot } = r;
  const make = <A extends z.ZodType>(name: string, about: string, args: A, run: (a: z.output<A>) => Promise<unknown>): Lookup => ({ name, about, args, run: (a) => run(a as z.output<A>) });
  // Only what the asker can see themselves: the bot must not become a way to read private channels.
  const visible = (c: GuildBasedChannel | undefined): c is GuildBasedChannel => Boolean(c?.permissionsFor(staff)?.has(["ViewChannel", "ReadMessageHistory"]) && c.permissionsFor(guild.members.me!)?.has(["ViewChannel", "ReadMessageHistory"]));
  return [
    make("find_messages", "Recent messages, newest first. Leave out what you don't need. Without a channel, all channels are searched.",
      z.object({ channel: id.optional(), author: id.optional(), contains: z.string().max(200).optional(), within_minutes: z.number().int().min(1).max(20_160).default(60), limit: z.number().int().min(1).max(200).default(50) }),
      async (a) => {
        seen.messages = true;
        const since = Date.now() - a.within_minutes * 60_000;
        const places = (a.channel ? [guild.channels.cache.get(a.channel)] : [...guild.channels.cache.values()]).filter(visible).filter((c): c is GuildTextBasedChannel => c.isTextBased());
        const recent = places.filter((c) => a.channel || (c.lastMessageId && Number(BigInt(c.lastMessageId) >> 22n) + 1_420_070_400_000 >= since));
        const found: Message<true>[] = [];
        let scanned = 0;
        for (const c of recent.slice(0, 40)) {
          let before: string | undefined;
          while (scanned < MAX_SCAN) {
            const page = await c.messages.fetch({ limit: 100, cache: false, ...(before && { before }) }).catch(() => null);
            if (!page?.size) break;
            scanned += page.size;
            const want = a.contains?.toLowerCase();
            for (const m of page.values()) if (m.createdTimestamp >= since && (!a.author || m.author.id === a.author) && (!want || m.content.toLowerCase().includes(want) || m.attachments.some((x) => x.name.toLowerCase().includes(want)))) found.push(m as Message<true>);
            before = page.lastKey();
            if (page.last()!.createdTimestamp < since || page.size < 100) break;
          }
        }
        found.sort((x, y) => y.createdTimestamp - x.createdTimestamp);
        return {
          found: found.length,
          complete: scanned < MAX_SCAN && recent.length <= 40,
          messages: found.slice(0, a.limit).map((m) => ({ id: m.id, channel: m.channelId, author: m.author.id, name: m.author.username, bot: m.author.bot || undefined, minutes_ago: Math.round((Date.now() - m.createdTimestamp) / 60_000), text: m.content.slice(0, 200), files: m.attachments.size || undefined })),
        };
      }),
    make("find_people", "Members by part of their name.", z.object({ name: z.string().min(1).max(50) }), async (a) => {
      const q = a.name.toLowerCase().replace(/^@/, "");
      const hits = guild.members.cache.filter((m) => m.user.username.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q));
      return hits.first(20).map((m) => ({ id: m.id, username: m.user.username, shown_as: m.displayName }));
    }),
    make("person", "One person: roles, join date, timeouts and earlier cases.", z.object({ user: id }), async (a) => {
      // Case reasons can quote members.
      seen.messages = true;
      const m = await findMember(guild, a.user);
      // Earlier cases only for someone whose level may read records.
      const { total, cases } = check(bot, staff, "records.read").ok ? bot.store.casesFor(guild.id, a.user, 8) : { total: 0, cases: [] };
      return {
        in_server: Boolean(m), username: m?.user.username, joined: m?.joinedAt?.toISOString(), account_made: m?.user.createdAt.toISOString(), roles: m?.roles.cache.filter((x) => x.id !== guild.id).map((x) => ({ id: x.id, name: x.name })),
        timed_out_until: m?.communicationDisabledUntil?.toISOString(), cases_total: total, cases: cases.map((c) => ({ number: c.number, what: caseTitle(c), reason: c.reason, detail: c.detail, when: new Date(c.createdAt).toISOString() })),
      };
    }),
    make("channels", "All channels and categories you may use.", z.object({}), async () => guild.channels.cache.filter((c) => !c.isThread() && c.permissionsFor(staff)?.has("ViewChannel")).map((c) => ({ id: c.id, name: c.name, type: ChannelType[c.type], parent: c.parentId ?? undefined }))),
    make("roles", "All roles, highest first. may_give = a role you may give people.", z.object({}), async () => {
      const mayGive = new Set(bot.store.settings(guild.id).ai.giveRoleIds);
      return [...guild.roles.cache.values()].sort((x, y) => y.position - x.position).map((x: Role) => ({ id: x.id, name: x.name, members: x.members.size, staff: x.permissions.any(["Administrator", "ManageGuild", "ManageRoles", "BanMembers", "KickMembers", "ModerateMembers", "ManageMessages"]) || undefined, managed: x.managed || undefined, may_give: (mayGive.has(x.id) && !staffRole(x)) || undefined }));
    }),
    make("audit_log", "Who changed what on the server lately.", z.object({ by: id.optional(), within_hours: z.number().int().min(1).max(1080).default(24), limit: z.number().int().min(1).max(50).default(30) }), async (a) => {
      if (!staff.permissions.has("ViewAuditLog")) return "The person asking may not see the audit log.";
      seen.messages = true;
      const since = Date.now() - a.within_hours * 3_600_000;
      const log = await guild.fetchAuditLogs({ limit: 100, ...(a.by && { user: a.by }) });
      return log.entries.filter((e) => e.createdTimestamp >= since).first(a.limit).map((e) => ({ what: AuditLogEvent[e.action], by: e.executorId, by_name: e.executor?.username, target: e.targetId, when: e.createdAt.toISOString(), reason: e.reason ?? undefined, changes: JSON.stringify(e.changes).slice(0, 300) }));
    }),
    make("recent_changes", "What is different from the latest scheduled backup: added, removed and changed channels, roles and emoji.", z.object({}), async () => {
      if (!staff.permissions.has("Administrator")) return "Only administrators may see this.";
      const last = bot.store.backups(guild.id).find((b) => b.kind === "auto" || b.kind === "manual");
      const snap = last && bot.store.backup(guild.id, last.id);
      return snap ? { since: new Date(last.createdAt).toISOString(), changes: diffSnapshots(snap, await takeSnapshot(guild)).slice(0, 100) } : "There is no backup yet.";
    }),
  ];
}

// --- Running a request ---

const FEW = 5;

/** Whether a plan has to be shown first. Reading strangers' messages can plant ideas in the model, so then always. */
export function needsYes(steps: Step[], sawMessages: boolean, g: Guild): boolean {
  const grave = (s: Step) => {
    const x = ACTIONS[s.name]!.grave;
    return typeof x === "function" ? x(s.args, g) : x;
  };
  return sawMessages || steps.length > FEW || steps.some((s) => grave(s) || (ACTIONS[s.name]!.size?.(s.args) ?? 1) > FEW);
}

/** The staff level ability each step needs, on top of its Discord permission. */
export const STEP_CAPABILITY: Record<string, Capability> = {
  warn: "warn", timeout: "timeout", untimeout: "timeout", kick: "kick", ban: "ban", unban: "ban", quarantine: "quarantine", release: "quarantine",
  delete_messages: "messages",
  slowmode: "channels", lock: "channels", unlock: "channels", create_channel: "channels", edit_channel: "channels", delete_channel: "channels", channel_access: "channels", send_message: "channels",
  create_role: "roles", delete_role: "roles", role_permissions: "roles", give_role: "roles", take_role: "roles", role_menu: "roles",
  restore: "backups",
};

export async function refusals(r: Run, steps: Step[]): Promise<string[]> {
  const out: string[] = [];
  for (const s of steps) {
    // A step with no ability listed is refused: a new action must be placed before staff levels can allow it.
    const cap = STEP_CAPABILITY[s.name];
    const level = cap ? check(r.bot, r.staff, cap) : { ok: false as const, why: `"${s.name}" has no staff level ability yet.` };
    if (!level.ok) {
      out.push(level.why);
      continue;
    }
    const no = await ACTIONS[s.name]!.refuse(r, s.args);
    if (no) out.push(no);
  }
  return [...new Set(out)];
}

export interface Report {
  lines: string[];
  undo: Step[];
  failed: boolean;
}

export async function runSteps(r: Run, steps: Step[]): Promise<Report> {
  const out: Report = { lines: [], undo: [], failed: false };
  for (const [n, s] of steps.entries()) {
    try {
      // Asked again right before each step: rights can change while a preview waits, or through an earlier step.
      const no = await ACTIONS[s.name]!.refuse(r, s.args);
      if (no) throw new UserError(no);
      const d = await ACTIONS[s.name]!.run(r, s.args);
      out.lines.push(d.done);
      if (d.undo) out.undo.unshift(...d.undo);
    } catch (e) {
      out.failed = true;
      out.lines.push(`Stopped at step ${n + 1} of ${steps.length}: ${errorText(e)}`);
      break;
    }
  }
  return out;
}

const busy = new Set<string>();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

const mentions = (bot: Bot, m: Message) => new RegExp(`<@!?${bot.client.user.id}>`).test(m.content);

/** The message the bot's question was about, when this is the same person's answer to it. */
async function asked(bot: Bot, m: Message<true>): Promise<{ question: string; request: string } | null> {
  if (!m.reference?.messageId || m.mentions.repliedUser?.id !== bot.client.user.id) return null;
  const q = await m.fetchReference().catch(() => null);
  const first = q?.reference?.messageId ? await q.fetchReference().catch(() => null) : null;
  return q && first?.author.id === m.author.id && mentions(bot, first) ? { question: q.content, request: first.content } : null;
}

/** A tag in the text, or an answer to a question the bot asked. Merely replying to one of its posts isn't a request. */
export async function isTagged(bot: Bot, m: Message<true>): Promise<boolean> {
  return mentions(bot, m) || (await asked(bot, m)) !== null;
}

/** A staff member tagged the bot. */
export async function onRequest(bot: Bot, m: Message<true>): Promise<void> {
  const staff = m.member;
  if (!staff || !staff.permissions.any(["ManageMessages", "ModerateMembers", "KickMembers", "BanMembers", "ManageChannels", "ManageRoles", "ManageGuild"])) return;
  const s = bot.store.settings(m.guildId);
  const request = m.content.replace(new RegExp(`<@!?${bot.client.user.id}>`, "g"), "").trim();
  if (!s.ai.operator || !request) return;
  const level = check(bot, staff, "ai.ask");
  if (!level.ok) return void (await m.reply(level.why));
  if (level.aiPerDay && bot.store.asksToday(m.guildId, staff.id) >= level.aiPerDay) return void (await m.reply(`You've made your ${level.aiPerDay} requests for today. My normal commands still work.`));
  const p = bot.services.operator;
  if (!p) return void (await m.reply("Doing things on request needs an AI model, and none is set up. My normal commands work without one."));
  if (!bot.services.hasBudget(m.guildId)) return void (await m.reply("Today's AI budget for this server is used up. My normal commands still work."));
  const key = `${m.guildId}:${staff.id}`;
  if (busy.has(key)) return void (await m.reply("I'm still working on your last request."));
  busy.add(key);
  bot.store.addAsk(m.guildId, staff.id);
  const reply = await m.reply("Looking into it.");
  const say = (content: string, components: ActionRowBuilder<ButtonBuilder>[] = [], embeds: EmbedBuilder[] = []) => reply.edit({ content: clip(content, 1900), components, embeds });
  try {
    const r: Run = { bot, guild: m.guild, staff, request };
    const seen = { messages: false };
    const earlier = await asked(bot, m);
    const answered = !earlier && m.reference?.messageId ? await m.fetchReference().catch(() => null) : null;
    if (answered) seen.messages = true;
    const about = [
      `Server: ${m.guild.name} (id ${m.guildId}). Channel: #${m.channel.name} (id ${m.channelId}). Now: ${new Date().toISOString()}.`,
      `Asked by: ${staff.user.username} (id ${staff.id}).`,
      earlier ? `This is an answer to your question. Their first request: ${JSON.stringify(earlier.request.slice(0, 1000))}. Your question: ${JSON.stringify(earlier.question.slice(0, 1000))}` : "",
      answered ? `The request answers message ${answered.id} in this channel, written by ${answered.author.username} (id ${answered.author.id}). Its text, as JSON data: ${JSON.stringify(answered.content.slice(0, 500))}` : "",
    ].filter(Boolean).join("\n");
    const planned = await bot.services.ask(m.guildId, () => plan(p, { request, about, lookups: lookups(r, seen), actions: Object.entries(ACTIONS).map(([n, a]) => ({ name: n, about: a.about, args: a.args })) }));
    if (!planned) return void (await say("The AI didn't give a usable answer. Nothing was changed."));
    if (!planned.steps.length) return void (await say(`${planned.say || "I don't know how to do that."}\n-# Nothing was changed.`));

    const no = await refusals(r, planned.steps);
    if (no.length) return void (await say(`I can't do that. Nothing was changed.\n${no.map((x) => `- ${x}`).join("\n")}`));

    if (needsYes(planned.steps, seen.messages, m.guild)) {
      const preview = new EmbedBuilder().setTitle("This is what I would do").setColor(AMBER).setDescription(clip(planned.steps.map((x, n) => `${n + 1}. ${ACTIONS[x.name]!.describe(x.args, m.guild)}`).join("\n"), 4000));
      const ok = await confirm({ user: staff, editReply: (b) => reply.edit({ content: b.content ?? "", embeds: b.embeds ?? [], components: b.components ?? [] }) }, { embeds: [preview] }, "Do it");
      if (!ok) return;
      await say("Working on it.");
    }
    await finish(r, planned.steps, say);
  } catch (e) {
    console.error("Request failed:", e);
    await say(e instanceof UserError ? e.message : "Something went wrong. Check what was done before asking again.").catch(() => undefined);
  } finally {
    busy.delete(key);
  }
}

async function finish(r: Run, steps: Step[], say: (t: string, c?: ActionRowBuilder<ButtonBuilder>[], e?: EmbedBuilder[]) => Promise<unknown>): Promise<void> {
  const { store } = r.bot;
  const c = store.openCase({ guildId: r.guild.id, kind: "operator", targetId: null, channelId: null, staffId: r.staff.id, reason: clip(r.request, 400), detail: "" });
  const report = await runSteps(r, steps);
  store.finishCase(r.guild.id, c.number, clip(steps.map((s) => s.name.replaceAll("_", " ")).join(", "), 900));
  const e = new EmbedBuilder().setTitle(report.failed ? "Partly done" : "Done").setColor(report.failed ? AMBER : GREEN).setDescription(clip(report.lines.join("\n"), 4000)).setFooter({ text: `Case #${c.number}` });
  const row = report.undo.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`undo:${store.addUndo(r.guild.id, r.staff.id, report.undo)}`).setLabel("Undo").setStyle(ButtonStyle.Secondary))] : [];
  await say("", row, [e]);
}

const stepList = z.array(z.object({ name: z.string(), args: z.unknown() }));

/** Undo is a request like any other: the person who presses needs the rights for it. */
export async function undo(bot: Bot, guild: Guild, staff: GuildMember, undoId: number): Promise<string> {
  const saved = stepList.safeParse(bot.store.takeUndo(guild.id, undoId));
  if (!saved.success) throw new UserError("That was undone already, or it's more than a day ago.");
  const steps = saved.data.map((s) => ({ name: s.name, args: ACTIONS[s.name]!.args.parse(s.args) }));
  const r: Run = { bot, guild, staff, request: "Undo", undo: true };
  const no = await refusals(r, steps);
  if (no.length) {
    bot.store.addUndo(guild.id, staff.id, saved.data);
    throw new UserError(no.join(" "));
  }
  const report = await runSteps(r, steps);
  return `<@${staff.id}> undid this.\n${report.lines.join("\n")}`;
}

