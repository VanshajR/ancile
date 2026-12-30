import { MAX_TIMEOUT_MS, type MemberFacts, type RoleFacts } from "@ancile/core";
import type { Case, Store } from "@ancile/db";
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, DiscordAPIError, EmbedBuilder, escapeMarkdown, RESTJSONErrorCodes,
  type ChatInputCommandInteraction, type Client, type Guild, type GuildMember, type Message, type PermissionsBitField,
} from "discord.js";
import type { MemberPort } from "./actions.ts";
import type { BanPort } from "./tempbans.ts";

export type Command = ChatInputCommandInteraction<"cached">;

export const isApiError = (e: unknown, ...codes: number[]) => e instanceof DiscordAPIError && codes.includes(Number(e.code));

/** A 4xx answer means nothing was done. A timeout or a 5xx leaves it open. */
export const refused = (e: unknown) => e instanceof DiscordAPIError && e.status >= 400 && e.status < 500;

export function factsOf(m: GuildMember, permissions: Readonly<PermissionsBitField> = m.permissions): MemberFacts {
  return { id: m.id, isOwner: m.guild.ownerId === m.id, topRole: m.roles.highest.position, permissions: permissions.bitfield };
}

/** Asked fresh from Discord: a cached role list could let someone act on a person who was just promoted. */
export async function findMember(guild: Guild, userId: string): Promise<GuildMember | null> {
  try {
    return await guild.members.fetch({ user: userId, force: true });
  } catch (e) {
    if (isApiError(e, RESTJSONErrorCodes.UnknownMember, RESTJSONErrorCodes.UnknownUser)) return null;
    throw e;
  }
}

export const roleFacts = (guild: Guild): RoleFacts[] =>
  guild.roles.cache.map((r) => ({
    id: r.id, name: r.name, position: r.position, permissions: r.permissions.bitfield, isEveryone: r.id === guild.id, botId: r.tags?.botId ?? null,
  }));

/** Kept with a removal so staff can see what it was, and judge an appeal. */
export interface Evidence {
  text: string;
  files: string[];
  channelId: string;
  rule: string;
}
export const EVIDENCE_DAYS = 30;

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
export const evidenceOf = (m: Message<true>, rule: string): Evidence => ({ text: clip(m.content, 2000), files: m.attachments.map((a) => a.name), channelId: m.channelId, rule });
/** Behind a spoiler, with formatting made harmless and links that can't be clicked. */
export const shown = (text: string) => (text ? `||${escapeMarkdown(clip(text, 800).replace(/\b(https?):\/\//gi, "$1[:]//")).replaceAll("||", "| |")}||` : "(no text)");

const COLOURS: Partial<Record<Case["kind"], number>> = { warn: 0xe0a030, timeout: 0xe07b30, kick: 0xd9534f, ban: 0xb52b27, quarantine: 0xb52b27, incident: 0xb52b27 };
const TITLES: Record<Case["kind"], string> = {
  warn: "Warning", timeout: "Timeout", untimeout: "Timeout removed", kick: "Kick", ban: "Ban", unban: "Unban",
  purge: "Messages deleted", slowmode: "Slow mode", lock: "Channel locked", unlock: "Channel unlocked",
  quarantine: "Quarantine", release: "Released from quarantine", incident: "Attack stopped", operator: "Done on request", delete: "Message removed",
};
export const caseTitle = (c: Pick<Case, "kind">) => TITLES[c.kind];

export function caseEmbed(c: Case, evidence: Evidence | null = null): EmbedBuilder {
  const e = new EmbedBuilder()
    .setTitle(`${caseTitle(c)} | Case #${c.number}`)
    .setColor(COLOURS[c.kind] ?? 0x5b7f95)
    .setTimestamp(c.createdAt);
  if (c.targetId) e.addFields({ name: "Member", value: `<@${c.targetId}>\n\`${c.targetId}\``, inline: true });
  if (c.channelId) e.addFields({ name: "Channel", value: `<#${c.channelId}>`, inline: true });
  e.addFields({ name: "By", value: `<@${c.staffId}>`, inline: true });
  if (c.detail) e.addFields({ name: "Details", value: c.detail, inline: true });
  if (c.status !== "done") e.addFields({ name: "Status", value: c.status === "failed" ? "Failed, nothing was changed" : "Not confirmed: Discord did not answer", inline: true });
  e.addFields({ name: "Reason", value: escapeMarkdown(c.reason).slice(0, 1024) });
  if (evidence) e.addFields({ name: "Message", value: shown(evidence.text) });
  if (evidence?.files.length) e.addFields({ name: "Files", value: clip(evidence.files.map((f) => escapeMarkdown(f)).join(", "), 500) });
  return e;
}

/** True when it was posted, or when no log channel is set. */
export async function postCase(guild: Guild, store: Store, c: Case): Promise<boolean> {
  const id = store.settings(guild.id).logChannelId;
  if (!id) return true;
  try {
    const channel = await guild.channels.fetch(id);
    if (!channel?.isTextBased()) return false;
    // What was removed must not reappear where members can read it.
    const hidden = "permissionsFor" in channel && channel.permissionsFor(guild.roles.everyone)?.has("ViewChannel") === false;
    await channel.send({ embeds: [caseEmbed(c, hidden ? store.evidence<Evidence>(guild.id, c.number) : null)] });
    return true;
  } catch (e) {
    console.error(`Couldn't post in the log channel of server ${guild.id}:`, e instanceof Error ? e.message : e);
    return false;
  }
}

export function memberPort(guild: Guild, store: Store, evidence?: Evidence): MemberPort {
  return {
    async dm(userId, text, caseNumber) {
      const appeal = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`appeal:${guild.id}:${caseNumber}`).setLabel("Appeal").setStyle(ButtonStyle.Secondary));
      const sent = await guild.client.users.send(userId, { content: text.slice(0, 2000), components: [appeal] }).catch(() => null);
      return sent && { retract: async () => void (await sent.delete()) };
    },
    timeout: async (id, ms, reason) => void (await guild.members.edit(id, { communicationDisabledUntil: ms === null ? null : Date.now() + ms, reason })),
    kick: async (id, reason) => void (await guild.members.kick(id, reason)),
    ban: async (id, deleteMessageSeconds, reason) => void (await guild.bans.create(id, { deleteMessageSeconds, reason })),
    unban: async (id, reason) => void (await guild.bans.remove(id, reason)),
    async quarantine(id, reason) {
      const m = await guild.members.fetch({ user: id, force: true });
      const mine = guild.members.me!.roles.highest.position;
      const hidden = guild.roles.cache.get(store.settings(guild.id).quarantineRoleId ?? "");
      const off = m.roles.cache.filter((r) => r.id !== guild.id && r.id !== hidden?.id && !r.managed && r.position < mine);
      store.saveQuarantine(guild.id, id, [...off.keys()]);
      const keep = m.roles.cache.filter((r) => r.id !== guild.id && !off.has(r.id));
      if (hidden && hidden.position < mine) keep.set(hidden.id, hidden);
      await m.roles.set(keep, reason);
      // Refused when a role we can't touch still gives them Administrator. The roles above are off either way.
      await m.timeout(MAX_TIMEOUT_MS, reason).catch((e) => console.error(`Quarantine: couldn't time out ${id}:`, e instanceof Error ? e.message : e));
    },
    async release(id, reason) {
      const m = await guild.members.fetch({ user: id, force: true });
      const mine = guild.members.me!.roles.highest.position;
      const back = (store.quarantine(guild.id, id) ?? []).filter((r) => (guild.roles.cache.get(r)?.position ?? Infinity) < mine);
      if (back.length) await m.roles.add(back, reason);
      const { quarantineRoleId } = store.settings(guild.id);
      if (quarantineRoleId && m.roles.cache.has(quarantineRoleId)) await m.roles.remove(quarantineRoleId, reason);
      await m.timeout(null, reason);
      store.dropQuarantine(guild.id, id);
    },
    refused,
    log: (c) => {
      if (evidence) store.saveEvidence(guild.id, c.number, evidence, EVIDENCE_DAYS);
      return postCase(guild, store, c);
    },
  };
}

export function banPort(client: Client<true>, store: Store): BanPort {
  // A server that is down for the moment isn't in the cache either, so this is retried, not dropped.
  const guildOf = (id: string) => {
    const g = client.guilds.cache.get(id);
    if (!g?.available) throw new Error("server not reachable");
    return g;
  };
  return {
    botId: client.user.id,
    async banReason(guildId, userId) {
      try {
        return (await guildOf(guildId).bans.fetch({ user: userId, force: true })).reason ?? "";
      } catch (e) {
        if (isApiError(e, RESTJSONErrorCodes.UnknownBan)) return null;
        throw e;
      }
    },
    unban: async (guildId, userId, reason) => void (await guildOf(guildId).bans.remove(userId, reason)),
    refused,
    log: async (c) => postCase(guildOf(c.guildId), store, c),
  };
}
