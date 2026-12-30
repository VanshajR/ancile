import { CHECKS, settingsSchema, type Capability, type Check, type PermissionName, type Settings } from "@ancile/core";
import { escapeMarkdown, type Guild, type GuildMember } from "discord.js";
import { z } from "zod";
import { logAccess } from "./access.ts";
import type { Bot } from "./context.ts";
import { canEdit, ownerOnly, SECTIONS } from "./dashboard.ts";
import { action, botInChannel, channelOf, id, inChannel, name, sees, type Action, type Run } from "./steps.ts";

// Ancile's own settings, changed by asking. The rights are those of the dashboard and the commands: Manage Server plus the staff
// level for that part. Not possible this way: staff levels, trusted people, the roles it may give, the verification role.

/** What can be set, and which part of the settings it belongs to. */
const KEYS = {
  "antinuke.enabled": "security", "antinuke.sensitivity": "security", "antinuke.repair": "security",
  "raid.enabled": "security", "raid.sensitivity": "security", "raid.action": "security",
  "heat.enabled": "security", "heat.sensitivity": "security",
  "gate.minAgeHours": "security", "gate.needAvatar": "security", "backups.enabled": "security",
  "automod.slurs": "automod", "automod.scams": "automod", "automod.invites": "automod", "automod.files": "automod", "automod.nsfw": "automod", "automod.followLinks": "automod",
  "ai.mode": "ai", "ai.scan": "ai", "ai.rules": "ai", "ai.maxTimeoutHours": "ai", "ai.dailyTokens": "ai",
  "dmMembers": "general", "logChannelId": "general", "alertChannelId": "general", "welcome.channelId": "general", "welcome.text": "general",
} as const;
type Key = keyof typeof KEYS;
const keys = Object.keys(KEYS) as Key[];
const CHANNEL_KEYS: readonly string[] = ["logChannelId", "alertChannelId", "welcome.channelId"];

const LABEL: Record<Check, string> = {
  flood: "Anti-flood", slurs: "Slur check", scams: "Scam site check", invites: "Invite check", files: "File check", nsfw: "Sexual picture check", links: "Following links", ai: "AI reading", automod: "All automod checks",
};
const sectionOf = (c: Check) => (c === "flood" ? "security" : c === "ai" ? "ai" : "automod");
export const capOfSection = (s: string): Capability => SECTIONS[s]!.cap!;

const read = (s: Settings, key: string): unknown => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], s);
const changeOf = (key: string, value: unknown): Record<string, unknown> => {
  const [a, b] = key.split(".") as [string, string?];
  return b ? { [a]: { [b]: value } } : { [a]: value };
};
/** The settings as they would be, or null when the value doesn't fit. */
function after(now: Settings, key: string, value: unknown): Settings | null {
  const [a, b] = key.split(".") as [keyof Settings, string?];
  const next = settingsSchema.safeParse({ ...now, [a]: b ? { ...(now[a] as object), [b]: value } : value });
  return next.success ? next.data : null;
}
const shown = (key: string, v: unknown) => (v === true ? "on" : v === false ? "off" : v === null || v === "" ? "none" : CHANNEL_KEYS.includes(key) ? `<#${v}>` : escapeMarkdown(String(v).slice(0, 300)));

/** Where a check is switched off. "automod" is the list /automod ignore keeps. */
export const offIn = (s: Settings, c: Check): string[] => (c === "automod" ? s.automod.ignoreChannelIds : (s.exceptions[c] ?? []));

/** In words, for /security view and /automod view. Null when there are none. */
export function exceptionsText(s: Settings, which: Check[]): string | null {
  const lines = which.filter((c) => offIn(s, c).length).map((c) => `${LABEL[c]}: ${offIn(s, c).map((x) => `<#${x}>`).join(" ")}`);
  return lines.length ? lines.join("\n").slice(0, 1000) : null;
}

export const TUNING: Record<string, Action> = {
  channel_check: action({
    about: 'Switch one or more of my own checks off (or on again) in one channel only. flood = anti-flood, anti-spam, message limits; automod = all content checks at once. For "this channel" use the id of the channel the request is in.',
    args: z.object({ channel: id, checks: z.array(z.enum(CHECKS)).min(1).max(CHECKS.length), on: z.boolean() }),
    grave: (a) => !a.on,
    refuse(r, a) {
      for (const c of a.checks) {
        const no = canEdit(r.bot, r.staff, sectionOf(c));
        if (no) return no;
      }
      const c = channelOf(r.guild, a.channel);
      if (!sees(c, r.staff)) return "I can't find that channel.";
      return c.isThread() ? "That's a thread. Say it in its channel, which covers all its threads." : null;
    },
    describe: (a, g) => `**${a.checks.map((c) => LABEL[c]).join(", ")}: ${a.on ? "on" : "off"}** in ${name(g, a.channel)}${a.checks.includes("flood") && !a.on ? "\nAn account that posts the same link in several channels is still stopped." : ""}`,
    async run(r, a) {
      const s = r.bot.store.settings(r.guild.id);
      const list = (c: Check) => (a.on ? offIn(s, c).filter((x) => x !== a.channel) : [...new Set([...offIn(s, c), a.channel])]);
      const changed = a.checks.filter((c) => list(c).length !== offIn(s, c).length);
      if (!changed.length) return { done: `That was ${a.on ? "on" : "off"} there already.` };
      const exceptions = { ...s.exceptions, ...Object.fromEntries(changed.filter((c) => c !== "automod").map((c) => [c, list(c)])) };
      r.bot.store.saveSettings(r.guild.id, { exceptions, ...(changed.includes("automod") && { automod: { ignoreChannelIds: list("automod") } }) } as never);
      const done = `${changed.map((c) => LABEL[c]).join(", ")}: ${a.on ? "on" : "off"} in <#${a.channel}>.`;
      await logAccess(r.bot, r.guild, `<@${r.staff.id}> asked me to change settings. ${done}`);
      return { done, undo: [{ name: "channel_check", args: { channel: a.channel, checks: changed, on: !a.on } }] };
    },
  }),
  bot_setting: action({
    about: 'Change one of my own settings for the whole server. See the bot_settings look-up for the keys and what they are now. heat = anti-flood, gate = who may join, sensitivity is low, normal or high. For one channel use channel_check.',
    args: z.object({ key: z.enum(keys as [Key, ...Key[]]).meta({ title: "key" }), value: z.union([z.boolean(), z.number(), z.string().max(4000), z.null()]) }),
    grave: true,
    refuse(r, a) {
      const no = canEdit(r.bot, r.staff, KEYS[a.key]);
      if (no) return no;
      const now = r.bot.store.settings(r.guild.id);
      const next = after(now, a.key, a.value);
      if (!next) return `${a.key} can't be set to ${shown("", a.value)}.`;
      const owner = ownerOnly(r.staff, now, next);
      if (owner || !CHANNEL_KEYS.includes(a.key) || a.value === null) return owner;
      return channelTrouble(r, String(a.value));
    },
    describe: (a) => `**Setting for the whole server** ${a.key}: ${shown(a.key, a.value)}`,
    async run(r, a) {
      const old = read(r.bot.store.settings(r.guild.id), a.key);
      r.bot.store.saveSettings(r.guild.id, changeOf(a.key, a.value) as never);
      const done = `${a.key}: ${shown(a.key, old)} is now ${shown(a.key, a.value)}.`;
      await logAccess(r.bot, r.guild, `<@${r.staff.id}> asked me to change settings. ${done}`);
      return { done, undo: [{ name: "bot_setting", args: { key: a.key, value: old } }] };
    },
  }),
};

const NEEDED: PermissionName[] = ["ViewChannel", "SendMessages", "EmbedLinks"];
function channelTrouble(r: Run, channel: string): string | null {
  if (!channelOf(r.guild, channel)?.isTextBased() || channelOf(r.guild, channel)!.isThread()) return "I can't find that text channel.";
  return inChannel(r, channel, "ViewChannel") ?? NEEDED.reduce<string | null>((no, p) => no ?? botInChannel(r, channel, p), null);
}

export const capOfTuning = (stepName: string, args: unknown): Capability =>
  stepName === "bot_setting" ? capOfSection(KEYS[(args as { key: Key }).key]) : capOfSection(sectionOf((args as { checks: Check[] }).checks[0]!));

/** For the look-up: only the parts this person may change. */
export function settingsView(bot: Bot, g: Guild, m: GuildMember): object | string {
  const s = bot.store.settings(g.id);
  const may = keys.filter((k) => canEdit(bot, m, KEYS[k]) === null);
  if (!may.length) return "The person asking may not see my settings.";
  return {
    settings: Object.fromEntries(may.map((k) => [k, read(s, k)])),
    off_in_channels: Object.fromEntries(CHECKS.filter((c) => offIn(s, c).length && canEdit(bot, m, sectionOf(c)) === null).map((c) => [c, offIn(s, c).filter((x) => sees(channelOf(g, x), m))])),
    values: { sensitivity: "low, normal, high", "raid.action": "kick, ban, timeout", "ai.mode": "off, suggest, auto", "ai.scan": "reports, suspicious, all" },
  };
}
