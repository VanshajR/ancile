import type { Step } from "@ancile/ai";
import { has, type PermissionName } from "@ancile/core";
import {
  ChannelType, escapeMarkdown, GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel,
  type AnyThreadChannel, type Guild, type GuildMember, type GuildTextBasedChannel, type TextChannel, type VoiceBasedChannel,
} from "discord.js";
import { z } from "zod";
import { saveBackup } from "./backup.ts";
import { errorText } from "./context.ts";
import { factsOf, findMember } from "./discord.ts";
import { setLockdown } from "./locks.ts";
import { noteAct } from "./security.ts";
import { action, audit, botInChannel, botLacks, channelOf, id, inChannel, lacks, name, people, roleTrouble, sees, users, type Action, type Run } from "./steps.ts";

// The rest of what staff do by hand: voice, nicknames, pins, threads, invites, events, the server itself.
// Every step asks for the same Discord permission the person would need without the bot.

const when = (d: string) => `<t:${Math.floor(Date.parse(d) / 1000)}:f>`;
const quoted = (s: string) => `"${escapeMarkdown(s)}"`;

/** Does something to each person. One who can't be done doesn't stop the others. */
async function each(list: string[], past: string, work: (u: string) => Promise<string | null>): Promise<{ ok: string[]; done: string }> {
  const ok: string[] = [];
  const no: string[] = [];
  for (const u of new Set(list)) {
    const why = await work(u).catch((e) => errorText(e));
    if (why) no.push(`<@${u}>: ${why}`);
    else ok.push(u);
  }
  return { ok, done: [ok.length ? `${people(ok)} ${past}.` : "", no.length ? `Not done for ${no.slice(0, 10).join("; ")}${no.length > 10 ? ` and ${no.length - 10} more` : ""}` : ""].filter(Boolean).join("\n") };
}

// --- Voice ---

/** Where someone is in voice, as far as the person asking can see. */
function voiceOf(r: Run, u: string): VoiceBasedChannel | null {
  const c = channelOf(r.guild, r.guild.voiceStates.cache.get(u)?.channelId ?? "");
  return sees(c, r.staff) && c.isVoiceBased() ? c : null;
}
const NOT_IN_VOICE = "not in a voice channel you can see";

function voiceTrouble(r: Run, list: string[], needs: PermissionName[]): string | null {
  const places = new Set(list.map((u) => voiceOf(r, u)?.id).filter((c) => c !== undefined));
  if (!places.size) return "Nobody you named is in a voice channel you can see.";
  for (const c of places) for (const p of needs) {
    const no = inChannel(r, c, p) ?? botInChannel(r, c, p);
    if (no) return no;
  }
  return null;
}

/** People move between channels, so the rights are checked again where each one is now. */
async function inVoice(r: Run, u: string, needs: PermissionName[], work: (m: GuildMember, c: VoiceBasedChannel) => Promise<unknown>): Promise<string | null> {
  const m = await findMember(r.guild, u);
  const c = voiceOf(r, u);
  if (!m || !c) return NOT_IN_VOICE;
  for (const p of needs) {
    const no = inChannel(r, c.id, p) ?? botInChannel(r, c.id, p);
    if (no) return no;
  }
  await work(m, c);
  return null;
}

const voice: Record<string, Action> = {
  voice_disconnect: action({
    about: 'Throw people out of voice; they stay on the server. This is what "kick from vc" and "kick everyone who is in a vc" mean.',
    args: z.object({ users }),
    grave: false,
    size: (a) => a.users.length,
    refuse: (r, a) => voiceTrouble(r, a.users, ["MoveMembers"]),
    describe: (a) => `**Disconnect from voice** (they stay on the server): ${people(a.users)}`,
    async run(r, a) {
      return { done: (await each(a.users, "disconnected from voice", (u) => inVoice(r, u, ["MoveMembers"], (m) => m.voice.disconnect(audit(r))))).done };
    },
  }),
  voice_move: action({
    about: "Move people who are in voice to another voice channel.",
    args: z.object({ users, to: id }),
    grave: false,
    size: (a) => a.users.length,
    refuse: (r, a) =>
      inChannel(r, a.to, "Connect") ?? (channelOf(r.guild, a.to)!.isVoiceBased() ? null : "That isn't a voice channel.") ?? inChannel(r, a.to, "MoveMembers")
      ?? botInChannel(r, a.to, "Connect") ?? botInChannel(r, a.to, "MoveMembers") ?? voiceTrouble(r, a.users, ["MoveMembers"]),
    describe: (a, g) => `**Move** to ${name(g, a.to)}: ${people(a.users)}`,
    async run(r, a) {
      const from = new Map<string, string[]>();
      const out = await each(a.users, `moved to <#${a.to}>`, (u) => inVoice(r, u, ["MoveMembers"], async (m, c) => {
        await m.voice.setChannel(a.to, audit(r));
        if (c.id !== a.to) from.set(c.id, [...(from.get(c.id) ?? []), u]);
      }));
      return { done: out.done, undo: [...from].map(([to, list]) => ({ name: "voice_move", args: { users: list, to } })) };
    },
  }),
  voice_mute: action({
    about: 'Server mute or deafen people who are in voice, or end it. "mute"/"deafen": true or false, leave out what stays. To stop someone everywhere use timeout.',
    args: z.object({ users, mute: z.boolean().optional(), deafen: z.boolean().optional() }),
    grave: false,
    size: (a) => a.users.length,
    refuse: (r, a) => (a.mute === undefined && a.deafen === undefined ? "Say whether to mute or to deafen." : voiceTrouble(r, a.users, muteNeeds(a))),
    describe: (a) => `**${muteWords(a)}** in voice: ${people(a.users)}`,
    async run(r, a) {
      const undo: Step[] = [];
      const out = await each(a.users, `${muteWords(a).toLowerCase()} in voice`, (u) => inVoice(r, u, muteNeeds(a), async (m) => {
        const was = { ...(a.mute !== undefined && { mute: Boolean(m.voice.serverMute) }), ...(a.deafen !== undefined && { deafen: Boolean(m.voice.serverDeaf) }) };
        await m.edit({ ...(a.mute !== undefined && { mute: a.mute }), ...(a.deafen !== undefined && { deaf: a.deafen }), reason: audit(r) });
        if (was.mute !== a.mute || was.deafen !== a.deafen) undo.push({ name: "voice_mute", args: { users: [u], ...was } });
      }));
      // Undo runs as one plan, so people with the same past go together.
      const same = new Map<string, Step>();
      for (const s of undo) {
        const { users: [u], ...was } = s.args as { users: string[] };
        const key = JSON.stringify(was);
        const have = same.get(key);
        if (have) (have.args as { users: string[] }).users.push(u!);
        else same.set(key, s);
      }
      return { done: out.done, undo: [...same.values()] };
    },
  }),
};
const muteNeeds = (a: { mute?: boolean | undefined; deafen?: boolean | undefined }): PermissionName[] => [...(a.mute !== undefined ? ["MuteMembers" as const] : []), ...(a.deafen !== undefined ? ["DeafenMembers" as const] : [])];
const muteWords = (a: { mute?: boolean | undefined; deafen?: boolean | undefined }) =>
  [a.mute === undefined ? "" : a.mute ? "Muted" : "Unmuted", a.deafen === undefined ? "" : a.deafen ? "Deafened" : "Undeafened"].filter(Boolean).join(" and ");

// --- Threads ---

const threadOf = (r: Run, x: string): AnyThreadChannel | null => {
  const c = channelOf(r.guild, x);
  return sees(c, r.staff) && c.isThread() ? c : null;
};

const EVENT_RIGHTS: PermissionName[] = ["ManageEvents", "CreateEvents"];
const anyOf = (r: Run, who: GuildMember, list: PermissionName[]) => list.some((p) => has(factsOf(who), p));

export const EVERYDAY: Record<string, Action> = {
  ...voice,

  nickname: action({
    about: 'Change someone\'s nickname on this server. Empty = back to their own name.',
    args: z.object({ user: id, nickname: z.string().max(32) }),
    grave: false,
    async refuse(r, a) {
      const self = a.user === r.staff.id;
      const no = lacks(r, self && !has(factsOf(r.staff), "ManageNicknames") ? "ChangeNickname" : "ManageNicknames") ?? botLacks(r, "ManageNicknames");
      if (no) return no;
      const m = await findMember(r.guild, a.user);
      if (!m) return "That person isn't in this server.";
      if (m.id === r.guild.ownerId) return "Discord only lets the owner change their own nickname.";
      if (!self && r.guild.ownerId !== r.staff.id && m.roles.highest.position >= r.staff.roles.highest.position) return "Their highest role is level with or above yours.";
      return m.id !== r.guild.members.me!.id && m.roles.highest.position >= r.guild.members.me!.roles.highest.position ? "Their highest role is level with or above mine." : null;
    },
    describe: (a) => `**Nickname** of <@${a.user}>: ${a.nickname ? quoted(a.nickname) : "none"}`,
    async run(r, a) {
      const m = (await findMember(r.guild, a.user))!;
      const old = m.nickname ?? "";
      await m.setNickname(a.nickname || null, audit(r));
      return { done: `Nickname of <@${a.user}> changed.`, undo: [{ name: "nickname", args: { user: a.user, nickname: old } }] };
    },
  }),

  pin_message: action({
    about: "Pin a message, or unpin it with pin false.",
    args: z.object({ channel: id, message: id, pin: z.boolean().default(true) }),
    grave: false,
    refuse: (r, a) => inChannel(r, a.channel, "PinMessages") ?? (channelOf(r.guild, a.channel)!.isTextBased() ? null : "That isn't a text channel.") ?? botInChannel(r, a.channel, "PinMessages"),
    describe: (a, g) => `**${a.pin ? "Pin" : "Unpin"}** message \`${a.message}\` in ${name(g, a.channel)}`,
    async run(r, a) {
      const { messages } = channelOf(r.guild, a.channel) as GuildTextBasedChannel;
      await (a.pin ? messages.pin(a.message, audit(r)) : messages.unpin(a.message, audit(r)));
      return { done: `${a.pin ? "Pinned" : "Unpinned"} a message in <#${a.channel}>.`, undo: [{ name: "pin_message", args: { ...a, pin: !a.pin } }] };
    },
  }),
  create_poll: action({
    about: "Post a poll. hours: how long it runs.",
    args: z.object({ channel: id, question: z.string().min(1).max(300), answers: z.array(z.string().min(1).max(55)).min(2).max(10), hours: z.number().int().min(1).max(768).default(24), several: z.boolean().default(false) }),
    grave: true,
    refuse: (r, a) => inChannel(r, a.channel, "SendMessages") ?? inChannel(r, a.channel, "SendPolls") ?? lacks(r, "ManageMessages") ?? (channelOf(r.guild, a.channel)!.isTextBased() ? null : "That isn't a text channel.") ?? botInChannel(r, a.channel, "SendPolls"),
    describe: (a, g) => `**Poll** in ${name(g, a.channel)} for ${a.hours} hours: ${quoted(a.question)}\n${a.answers.map((x) => `- ${escapeMarkdown(x)}`).join("\n")}`,
    async run(r, a) {
      const m = await (channelOf(r.guild, a.channel) as GuildTextBasedChannel).send({ poll: { question: { text: a.question }, answers: a.answers.map((text) => ({ text })), duration: a.hours, allowMultiselect: a.several } });
      return { done: `Posted: ${m.url}`, undo: [{ name: "delete_messages", args: { messages: [{ channel: a.channel, id: m.id }] } }] };
    },
  }),

  create_thread: action({
    about: 'Make a thread in a text channel, on a message if "message" is given.',
    args: z.object({ channel: id, name: z.string().min(1).max(100), message: id.optional(), private: z.boolean().default(false) }),
    grave: false,
    refuse(r, a) {
      const p: PermissionName = a.private ? "CreatePrivateThreads" : "CreatePublicThreads";
      const type = channelOf(r.guild, a.channel)?.type;
      return inChannel(r, a.channel, p) ?? (type === ChannelType.GuildText || (type === ChannelType.GuildAnnouncement && a.message && !a.private) ? null : "I can't make that thread in this kind of channel.") ?? botInChannel(r, a.channel, p);
    },
    describe: (a, g) => `**New ${a.private ? "private " : ""}thread** ${quoted(a.name)} in ${name(g, a.channel)}`,
    async run(r, a) {
      const c = channelOf(r.guild, a.channel) as TextChannel;
      const t = await c.threads.create({ name: a.name, reason: audit(r), ...(a.message ? { startMessage: a.message } : { type: (a.private ? ChannelType.PrivateThread : ChannelType.PublicThread) as ChannelType.PublicThread }) });
      if (a.private) await t.members.add(r.staff.id).catch(() => undefined);
      return { done: `Made <#${t.id}>.`, undo: [{ name: "delete_thread", args: { thread: t.id } }] };
    },
  }),
  edit_thread: action({
    about: "Rename, close (archived) or lock a thread. Ids come from the threads look-up.",
    args: z.object({ thread: id, name: z.string().min(1).max(100).optional(), archived: z.boolean().optional(), locked: z.boolean().optional() }),
    grave: false,
    refuse: (r, a) => (threadOf(r, a.thread) ? (inChannel(r, a.thread, "ManageThreads") ?? botInChannel(r, a.thread, "ManageThreads")) : "I can't find that thread."),
    describe: (a, g) => `**Thread** ${name(g, a.thread)}: ${[a.name && `name ${quoted(a.name)}`, a.archived !== undefined && (a.archived ? "close" : "reopen"), a.locked !== undefined && (a.locked ? "lock" : "unlock")].filter(Boolean).join(", ")}`,
    async run(r, a) {
      const t = threadOf(r, a.thread)!;
      const old = { thread: t.id, ...(a.name && { name: t.name }), ...(a.archived !== undefined && { archived: Boolean(t.archived) }), ...(a.locked !== undefined && { locked: Boolean(t.locked) }) };
      await t.edit({ ...(a.name && { name: a.name }), ...(a.archived !== undefined && { archived: a.archived }), ...(a.locked !== undefined && { locked: a.locked }), reason: audit(r) });
      return { done: `Changed <#${t.id}>.`, undo: [{ name: "edit_thread", args: old }] };
    },
  }),
  delete_thread: action({
    about: "Delete a thread with its messages.",
    args: z.object({ thread: id }),
    grave: true,
    refuse: (r, a) => (threadOf(r, a.thread) ? (inChannel(r, a.thread, "ManageThreads") ?? botInChannel(r, a.thread, "ManageThreads")) : "I can't find that thread."),
    describe: (a, g) => `**Delete the thread** ${name(g, a.thread)} (${escapeMarkdown(channelOf(g, a.thread)?.name ?? "?")}). This can't be undone.`,
    async run(r, a) {
      const t = threadOf(r, a.thread)!;
      await t.delete(audit(r));
      return { done: `Deleted the thread ${escapeMarkdown(t.name)}.` };
    },
  }),

  edit_role: action({
    about: 'Change a role\'s name, color, whether it is shown apart (hoist) or can be pinged, or its place: "above" = the role it goes right above.',
    args: z.object({ role: id, name: z.string().min(1).max(100).optional(), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), hoist: z.boolean().optional(), mentionable: z.boolean().optional(), above: id.optional() }),
    grave: (a) => a.above !== undefined,
    // The place is right above a role that is itself below both of us, so it can't rise past anyone.
    refuse: (r, a) => lacks(r, "ManageRoles") ?? botLacks(r, "ManageRoles") ?? roleTrouble(r, a.role) ?? (a.above && a.above !== r.guild.id ? roleTrouble(r, a.above) : null) ?? (a.above === a.role ? "A role can't go above itself." : null),
    describe: (a) => `**Change the role** <@&${a.role}>: ${[a.name && `name ${quoted(a.name)}`, a.color, a.hoist !== undefined && `shown apart: ${a.hoist ? "yes" : "no"}`, a.mentionable !== undefined && `anyone can ping it: ${a.mentionable ? "yes" : "no"}`, a.above && `place: right above ${a.above === a.role ? "itself" : `<@&${a.above}>`}`].filter(Boolean).join(", ")}`,
    async run(r, a) {
      const role = r.guild.roles.cache.get(a.role)!;
      const old = { role: role.id, ...(a.name && { name: role.name }), ...(a.color && { color: `#${role.colors.primaryColor.toString(16).padStart(6, "0")}` }), ...(a.hoist !== undefined && { hoist: role.hoist }), ...(a.mentionable !== undefined && { mentionable: role.mentionable }) };
      if (a.name || a.color || a.hoist !== undefined || a.mentionable !== undefined) {
        await role.edit({ ...(a.name && { name: a.name }), ...(a.color && { colors: { primaryColor: Number.parseInt(a.color.slice(1), 16) } }), ...(a.hoist !== undefined && { hoist: a.hoist }), ...(a.mentionable !== undefined && { mentionable: a.mentionable }), reason: audit(r) });
      }
      let below: string | undefined;
      if (a.above) {
        const lower = [...r.guild.roles.cache.values()].filter((x) => x.position < role.position).sort((x, y) => y.position - x.position)[0];
        below = lower?.id;
        const base = r.guild.roles.cache.get(a.above)!.position;
        await role.setPosition(role.position < base ? base : base + 1, { reason: audit(r) });
      }
      return { done: `Changed <@&${role.id}>.`, undo: [{ name: "edit_role", args: { ...old, ...(below && { above: below }) } }] };
    },
  }),

  create_invite: action({
    about: "Make an invite link to a channel. hours 0 = never ends, max_uses 0 = no limit.",
    args: z.object({ channel: id, hours: z.number().int().min(0).max(168).default(24), max_uses: z.number().int().min(0).max(100).default(0) }),
    grave: false,
    refuse: (r, a) => inChannel(r, a.channel, "CreateInstantInvite") ?? (channelOf(r.guild, a.channel)!.isThread() || !("createInvite" in channelOf(r.guild, a.channel)!) ? "I can't make an invite to that." : null) ?? botInChannel(r, a.channel, "CreateInstantInvite"),
    describe: (a, g) => `**Invite** to ${name(g, a.channel)}, ${a.hours ? `for ${a.hours} hours` : "without end"}${a.max_uses ? `, ${a.max_uses} uses` : ""}`,
    async run(r, a) {
      const i = await (channelOf(r.guild, a.channel) as TextChannel).createInvite({ maxAge: a.hours * 3600, maxUses: a.max_uses, unique: true, reason: audit(r) });
      return { done: `Invite: ${i.url}`, undo: [{ name: "delete_invites", args: { codes: [i.code] } }] };
    },
  }),
  delete_invites: action({
    about: "Switch off invite links, by the codes from the invites look-up.",
    args: z.object({ codes: z.array(z.string().regex(/^[\w-]{2,40}$/)).min(1).max(100) }),
    grave: (a) => a.codes.length > 1,
    size: (a) => a.codes.length,
    refuse: (r) => lacks(r, "ManageGuild") ?? botLacks(r, "ManageGuild"),
    describe: (a) => `**Switch off ${a.codes.length} invite(s)**: ${a.codes.slice(0, 20).join(", ")}`,
    async run(r, a) {
      // Only this server's: the bot may hold rights on others.
      const here = await r.guild.invites.fetch();
      let n = 0;
      for (const code of a.codes) if (here.has(code)) {
        await r.guild.invites.delete(code, audit(r));
        n++;
      }
      return { done: `${n} of ${a.codes.length} invite(s) switched off.` };
    },
  }),

  create_event: action({
    about: 'Make a server event. Times are ISO with zone. Give a voice "channel", or a "place" in words and then also "end".',
    args: z.object({ name: z.string().min(1).max(100), about: z.string().max(1000).default(""), start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }).optional(), channel: id.optional(), place: z.string().min(1).max(100).optional() }),
    grave: true,
    refuse(r, a) {
      if (!anyOf(r, r.staff, EVENT_RIGHTS)) return "You need the Create Events permission for that.";
      if (!anyOf(r, r.guild.members.me!, EVENT_RIGHTS)) return "I need the Create Events permission for that. Add it to my role in Server Settings > Roles.";
      if (Date.parse(a.start) <= Date.now()) return "An event has to start in the future.";
      if (a.end && Date.parse(a.end) <= Date.parse(a.start)) return "An event can't end before it starts.";
      if (!a.channel) return a.place && a.end ? null : "I need a voice channel, or a place and an end.";
      return inChannel(r, a.channel, "Connect") ?? (channelOf(r.guild, a.channel)!.isVoiceBased() ? null : "That isn't a voice channel.");
    },
    describe: (a, g) => `**New event** ${quoted(a.name)}, ${when(a.start)}${a.end ? ` to ${when(a.end)}` : ""}, ${a.channel ? name(g, a.channel) : escapeMarkdown(a.place ?? "")}${a.about ? `\n${escapeMarkdown(a.about.slice(0, 300))}` : ""}`,
    async run(r, a) {
      const type = !a.channel ? GuildScheduledEventEntityType.External : channelOf(r.guild, a.channel)!.type === ChannelType.GuildStageVoice ? GuildScheduledEventEntityType.StageInstance : GuildScheduledEventEntityType.Voice;
      const e = await r.guild.scheduledEvents.create({
        name: a.name, scheduledStartTime: a.start, privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly, entityType: type, reason: audit(r),
        ...(a.end && { scheduledEndTime: a.end }), ...(a.about && { description: a.about }), ...(a.channel ? { channel: a.channel } : { entityMetadata: { location: a.place! } }),
      });
      return { done: `Made the event: ${e.url}`, undo: [{ name: "delete_event", args: { event: e.id } }] };
    },
  }),
  delete_event: action({
    about: "Delete a server event, by the id from the events look-up.",
    args: z.object({ event: id }),
    grave: true,
    refuse: (r, a) => lacks(r, "ManageEvents") ?? botLacks(r, "ManageEvents") ?? (r.guild.scheduledEvents.cache.has(a.event) ? null : "I can't find that event."),
    describe: (a, g) => `**Delete the event** ${quoted(g.scheduledEvents.cache.get(a.event)?.name ?? a.event)}`,
    async run(r, a) {
      await r.guild.scheduledEvents.delete(a.event);
      return { done: "Deleted the event." };
    },
  }),

  emoji: action({
    about: "Rename one of the server's emoji, or delete it. Ids come from the emoji look-up.",
    args: z.object({ emoji: id, name: z.string().regex(/^\w{2,32}$/).optional(), delete: z.boolean().default(false) }),
    grave: (a) => a.delete,
    refuse: (r, a) => lacks(r, "ManageGuildExpressions") ?? botLacks(r, "ManageGuildExpressions") ?? (!r.guild.emojis.cache.has(a.emoji) ? "I can't find that emoji." : a.delete || a.name ? null : "Say the new name."),
    describe: (a, g) => `**${a.delete ? "Delete" : "Rename"} the emoji** :${g.emojis.cache.get(a.emoji)?.name ?? "?"}:${a.delete ? "" : ` to :${a.name}:`}`,
    async run(r, a) {
      const e = r.guild.emojis.cache.get(a.emoji)!;
      const old = e.name ?? "emoji";
      if (!a.delete) {
        await e.edit({ name: a.name!, reason: audit(r) });
        return { done: `:${old}: is now :${a.name}:.`, undo: [{ name: "emoji", args: { emoji: e.id, name: old } }] };
      }
      await saveBackup(r.bot, r.guild, "before", `Before deleting emoji ${old}`.slice(0, 100));
      await e.delete(audit(r));
      noteAct(r.bot, r.guild, r.staff.id, "emojiDelete", e.id);
      return { done: `Deleted :${old}:.`, undo: [{ name: "restore", args: { ids: [e.id] } }] };
    },
  }),

  lockdown: action({
    about: "Stop members from posting in every channel at once (on true), or end that.",
    args: z.object({ on: z.boolean() }),
    grave: true,
    refuse: (r) => lacks(r, "ManageGuild") ?? botLacks(r, "ManageRoles"),
    describe: (a) => (a.on ? "**Lock the whole server**: members can't post in any channel" : "**End the lockdown**: open every channel I locked"),
    async run(r, a) {
      const out = await setLockdown(r.bot, r.guild, a.on, audit(r));
      return { done: `${a.on ? "Locked" : "Opened"} ${out.changed} channel(s)${out.failed ? `, ${out.failed} failed` : ""}.`, ...(out.changed && { undo: [{ name: "lockdown", args: { on: !a.on } }] }) };
    },
  }),
  edit_server: action({
    about: "Change the server: name, verification level 0 (none) to 4 (highest), channel for system messages, AFK voice channel and minutes.",
    args: z.object({ name: z.string().min(2).max(100).optional(), verification: z.number().int().min(0).max(4).optional(), system_channel: id.nullable().optional(), afk_channel: id.nullable().optional(), afk_minutes: z.union([z.literal(1), z.literal(5), z.literal(15), z.literal(30), z.literal(60)]).optional() }),
    grave: true,
    refuse(r, a) {
      const no = lacks(r, "ManageGuild") ?? botLacks(r, "ManageGuild") ?? (a.system_channel ? inChannel(r, a.system_channel, "ViewChannel") : null) ?? (a.afk_channel ? inChannel(r, a.afk_channel, "ViewChannel") : null);
      if (no) return no;
      if (a.system_channel && channelOf(r.guild, a.system_channel)!.type !== ChannelType.GuildText) return "System messages need a text channel.";
      return a.afk_channel && channelOf(r.guild, a.afk_channel)!.type !== ChannelType.GuildVoice ? "The AFK channel has to be a voice channel." : null;
    },
    describe: (a, g) => `**Change the server**: ${[a.name && `name ${quoted(a.name)}`, a.verification !== undefined && `verification level ${a.verification}`, a.system_channel !== undefined && `system messages: ${a.system_channel ? name(g, a.system_channel) : "off"}`, a.afk_channel !== undefined && `AFK channel: ${a.afk_channel ? name(g, a.afk_channel) : "none"}`, a.afk_minutes && `AFK after ${a.afk_minutes} minutes`].filter(Boolean).join(", ")}`,
    async run(r, a) {
      const g = r.guild;
      const old = { ...(a.name && { name: g.name }), ...(a.verification !== undefined && { verification: g.verificationLevel }), ...(a.system_channel !== undefined && { system_channel: g.systemChannelId }), ...(a.afk_channel !== undefined && { afk_channel: g.afkChannelId }), ...(a.afk_minutes && { afk_minutes: g.afkTimeout / 60 }) };
      await g.edit({ ...(a.name && { name: a.name }), ...(a.verification !== undefined && { verificationLevel: a.verification }), ...(a.system_channel !== undefined && { systemChannel: a.system_channel }), ...(a.afk_channel !== undefined && { afkChannel: a.afk_channel }), ...(a.afk_minutes && { afkTimeout: a.afk_minutes * 60 }), reason: audit(r) });
      return { done: "Changed the server.", undo: [{ name: "edit_server", args: old }] };
    },
  }),
};

/** Everyone in voice, by channel, as far as the person asking can see. */
export const inVoiceNow = (g: Guild, staff: GuildMember) =>
  [...g.channels.cache.values()].filter((c): c is VoiceBasedChannel => c.isVoiceBased() && sees(c, staff)).map((c) => ({
    channel: c.id, name: c.name,
    people: [...g.voiceStates.cache.values()].filter((v) => v.channelId === c.id).map((v) => ({ id: v.id, username: g.members.cache.get(v.id)?.user.username, bot: g.members.cache.get(v.id)?.user.bot || undefined, muted: v.serverMute || undefined, deafened: v.serverDeaf || undefined })),
  })).filter((c) => c.people.length);
