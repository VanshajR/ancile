import type { Step } from "@ancile/ai";
import { has, permissionLabel, type MemberFacts, type PermissionName } from "@ancile/core";
import { ChannelType, PermissionFlagsBits, type Guild, type GuildBasedChannel, type GuildMember } from "discord.js";
import { z } from "zod";
import type { Bot } from "./context.ts";
import { factsOf } from "./discord.ts";

// What the steps of a request share: who asks, and the checks on their rights.

/** The titles are what the model sees instead of the pattern. */
export const id = z.string().regex(/^(?:\d{5,20}|new:.{1,100})$/).meta({ title: "id" });
export const users = z.array(id).min(1).max(200);
export const reason = z.string().max(300).default("");
export const permission = z.enum(Object.keys(PermissionFlagsBits).filter((p) => p !== "Administrator") as [PermissionName, ...PermissionName[]]).meta({ title: "permission" });

export interface Run {
  bot: Bot;
  guild: Guild;
  staff: GuildMember;
  /** The original sentence, for the audit log. */
  request: string;
  /** Pressing Undo: roles the request took may be given back, listed or not. */
  undo?: boolean;
}

export interface Action<A extends z.ZodType = z.ZodType> {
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
  run(r: Run, a: z.output<A>): Promise<{ done: string; undo?: Step[]; /** Id of what it created. */ made?: string }>;
}
export const action = <A extends z.ZodType>(a: Action<A>): Action => a as unknown as Action;

export const audit = (r: Run) => `Ancile, asked by ${r.staff.user.username}: ${r.request}`.replace(/\s+/g, " ").slice(0, 512);
export const channelOf = (g: Guild, x: string): GuildBasedChannel | undefined => g.channels.cache.get(x);
export const name = (g: Guild, x: string) => (g.channels.cache.has(x) ? `<#${x}>` : `\`${x}\``);
export const people = (list: string[]) => `${list.slice(0, 20).map((u) => `<@${u}>`).join(" ")}${list.length > 20 ? ` and ${list.length - 20} more` : ""}`;

const missing = (who: MemberFacts, p: PermissionName, where: string) => (has(who, p) ? null : `You need the ${permissionLabel(p)} permission${where || " for that"}.`);
export const lacks = (r: Run, p: PermissionName) => missing(factsOf(r.staff), p, "");

/** Whether this person can see a channel. Discord's channel rights say nothing about private threads: those are for their members. */
export function sees(c: GuildBasedChannel | null | undefined, m: GuildMember): c is GuildBasedChannel {
  if (!c?.permissionsFor(m)?.has("ViewChannel")) return false;
  return !(c.isThread() && c.type === ChannelType.PrivateThread) || c.permissionsFor(m).has("ManageThreads") || c.members.cache.has(m.id);
}
/** Voice channels keep their chat to those who may join them. */
export const reads = (c: GuildBasedChannel | null | undefined, m: GuildMember): c is GuildBasedChannel =>
  sees(c, m) && c.permissionsFor(m).has("ReadMessageHistory") && (!c.isVoiceBased() || c.permissionsFor(m).has("Connect"));

export const inChannel = (r: Run, channelId: string, p: PermissionName): string | null => {
  const c = channelOf(r.guild, channelId);
  // A channel they can't see is treated like one that doesn't exist.
  if (!sees(c, r.staff)) return "I can't find that channel.";
  // Posting in threads is a permission of its own.
  if (p === "SendMessages" && c.isThread()) p = "SendMessagesInThreads";
  return missing(factsOf(r.staff, c.permissionsFor(r.staff)), p, ` in <#${c.id}>`);
};

/** The bot's own right in a channel. Said before the preview, so nobody approves something that can't work. */
export const botInChannel = (r: Run, channelId: string, p: PermissionName): string | null => {
  const c = channelOf(r.guild, channelId);
  const me = r.guild.members.me!;
  return c && has(factsOf(me, c.permissionsFor(me)), p) ? null : `I need the ${permissionLabel(p)} permission in <#${channelId}>. Add it to my role in Server Settings > Roles.`;
};
export const botLacks = (r: Run, p: PermissionName): string | null =>
  has(factsOf(r.guild.members.me!), p) ? null : `I need the ${permissionLabel(p)} permission for that. Add it to my role in Server Settings > Roles.`;

export function roleTrouble(r: Run, roleId: string): string | null {
  const role = r.guild.roles.cache.get(roleId);
  if (!role || role.id === r.guild.id) return "I can't find that role.";
  if (role.managed) return `${role.name} belongs to a bot or to Discord.`;
  if (r.guild.ownerId !== r.staff.id && role.position >= r.staff.roles.highest.position) return `${role.name} is level with or above your highest role.`;
  if (role.position >= r.guild.members.me!.roles.highest.position) return `${role.name} is level with or above my role.`;
  return null;
}
