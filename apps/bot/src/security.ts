import { DANGEROUS_BITS, gainsDanger, spamTimeout, SUSPICIOUS, suspicion, type HeatVerdict, type NukeEvent, type NukeKind } from "@ancile/core";
import {
  ActionRowBuilder, AuditLogEvent, ButtonBuilder, ButtonStyle, EmbedBuilder, time, TimestampStyles,
  type Guild, type GuildAuditLogsEntry, type GuildMember, type Message,
} from "discord.js";
import { alertStaff, AMBER, RED } from "./alerts.ts";
import { restore, saveBackup, type Restored } from "./backup.ts";
import { errorText, inOrder, type Bot } from "./context.ts";
import { evidenceOf } from "./discord.ts";
import { moderate } from "./moderate.ts";

const MINUTE = 60_000;
const DAY = 86_400_000;

/** After an alarm, whatever the same person still had under way is undone too. */
interface Attack {
  until: number;
  last: number;
  /** Seen, but not repaired yet. */
  todo: NukeEvent[];
  all: NukeEvent[];
  repairing: boolean;
  repaired: Restored;
  show?: () => Promise<unknown>;
}
const open = new Map<string, Attack>();
const OPEN_MS = 2 * MINUTE;
/** Repairs start once this long nothing new was destroyed: a category must be back before its channels. */
const QUIET_MS = 1000;
const MAX_WAIT_MS = 10_000;

const SIMPLE: Partial<Record<AuditLogEvent, NukeKind>> = {
  [AuditLogEvent.ChannelDelete]: "channelDelete",
  [AuditLogEvent.ChannelCreate]: "channelCreate",
  [AuditLogEvent.RoleDelete]: "roleDelete",
  [AuditLogEvent.RoleCreate]: "roleCreate",
  [AuditLogEvent.MemberBanAdd]: "ban",
  [AuditLogEvent.MemberKick]: "kick",
  [AuditLogEvent.MemberPrune]: "prune",
  [AuditLogEvent.WebhookCreate]: "webhookCreate",
  [AuditLogEvent.WebhookDelete]: "webhookDelete",
  [AuditLogEvent.EmojiDelete]: "emojiDelete",
  [AuditLogEvent.BotAdd]: "botAdd",
};

/** What an audit log line means for anti-nuke. Null when it is harmless. */
export function readAudit(entry: Pick<GuildAuditLogsEntry, "action" | "targetId" | "changes">, guildId: string, rolePermissions: (id: string) => bigint, at: number): NukeEvent | null {
  const targetId = entry.targetId ?? null;
  const simple = SIMPLE[entry.action as AuditLogEvent];
  if (simple) return { kind: simple, targetId, at };
  const change = (key: string) => (entry.changes as { key: string; old?: unknown; new?: unknown }[]).find((c) => c.key === key);
  if (entry.action === AuditLogEvent.GuildUpdate) return change("vanity_url_code") ? { kind: "vanityChange", targetId, at } : null;
  if (entry.action === AuditLogEvent.RoleUpdate) {
    const p = change("permissions");
    if (!p) return null;
    const before = BigInt(String(p.old ?? 0));
    if (!gainsDanger(before, BigInt(String(p.new ?? 0)))) return null;
    return { kind: targetId === guildId ? "everyoneGrant" : "dangerousGrant", targetId, at, before: String(before) };
  }
  if (entry.action === AuditLogEvent.MemberRoleUpdate) {
    const added = (change("$add")?.new ?? []) as { id: string }[];
    const bad = added.find((r) => (rolePermissions(r.id) & DANGEROUS_BITS) !== 0n);
    return bad ? { kind: "dangerousGrant", targetId, at, before: `role:${bad.id}` } : null;
  }
  return null;
}

export function onAudit(bot: Bot, entry: GuildAuditLogsEntry, guild: Guild): void {
  const by = entry.executorId;
  // Our own acts are counted against whoever asked for them, in moderate().
  if (!by || by === bot.client.user.id) return;
  const event = readAudit(entry, guild.id, (id) => guild.roles.cache.get(id)?.permissions.bitfield ?? 0n, Date.now());
  if (event) countAct(bot, guild, by, event);
}

export function noteAct(bot: Bot, guild: Guild, by: string, kind: NukeKind, targetId: string | null, before?: string): void {
  countAct(bot, guild, by, { kind, targetId, at: Date.now(), ...(before !== undefined && { before }) });
}

function countAct(bot: Bot, guild: Guild, by: string, event: NukeEvent): void {
  const s = bot.store.settings(guild.id);
  if (!s.antinuke.enabled || by === guild.ownerId) return;
  const key = `${guild.id}:${by}`;
  const attack = open.get(key);
  if (attack && attack.until > event.at) {
    attack.todo.push(event);
    attack.all.push(event);
    attack.last = event.at;
    // Until the first message is posted, stopNuke itself starts the repair.
    if (attack.show) void repairAll(bot, guild, attack).catch((e) => console.error("Repair failed:", errorText(e)));
    return;
  }
  const events = bot.nuke.record(guild.id, by, event, { sensitivity: s.antinuke.sensitivity, trusted: s.trustedIds.includes(by) });
  if (!events) return;
  const started: Attack = { until: event.at + OPEN_MS, last: event.at, todo: [...events], all: [...events], repairing: false, repaired: { done: [], problems: [] } };
  open.set(key, started);
  void stopNuke(bot, guild, by, started).catch((e) => console.error(`Anti-nuke failed in server ${guild.id}:`, e));
}

/** Everything at once and in the right order. What comes in meanwhile gets another round. */
async function repairAll(bot: Bot, guild: Guild, a: Attack): Promise<void> {
  if (a.repairing) return;
  a.repairing = true;
  try {
    if (bot.store.settings(guild.id).antinuke.repair) {
      while (a.todo.length) {
        const from = Date.now();
        while (Date.now() - a.last < QUIET_MS && Date.now() - from < MAX_WAIT_MS) await new Promise((r) => setTimeout(r, 200));
        const r = await inOrder(`nuke:${guild.id}`, () => repair(bot, guild, a.todo.splice(0)));
        a.repaired.done.push(...r.done);
        a.repaired.problems.push(...r.problems);
      }
    }
  } finally {
    a.repairing = false;
    await a.show?.();
  }
}

const countOf = (events: NukeEvent[]): string => {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  return [...counts].map(([k, n]) => `${n} x ${k.replace(/([A-Z])/g, " $1").toLowerCase()}`).join(", ");
};

async function stopNuke(bot: Bot, guild: Guild, by: string, attack: Attack): Promise<void> {
  // Stop them first. Everything else can wait.
  const member = await guild.members.fetch(by).catch(() => null);
  const kind = member?.user.bot ? "kick" : "quarantine";
  let stopped: string;
  try {
    const out = member ? await moderate(bot, guild, { by: "bot", targetId: by, action: { kind }, reason: "Anti-nuke: too many destructive actions in a short time" }) : null;
    stopped = !out ? "They already left the server." : out.ok ? (kind === "kick" ? "The bot was kicked." : "They lost their roles and are timed out.") : `**I could not stop them:** ${out.why}`;
  } catch (e) {
    stopped = `**I could not stop them:** ${errorText(e)}`;
  }

  const repairs = bot.store.settings(guild.id).antinuke.repair;
  const at = new Date();
  const draw = (busy: boolean) => {
    const { done, problems } = attack.repaired;
    const e = new EmbedBuilder().setTitle("Anti-nuke: attack stopped").setColor(RED).setTimestamp(at)
      .addFields({ name: "Who", value: `<@${by}>\n\`${by}\`` }, { name: "What they did", value: countOf(attack.all).slice(0, 1000) }, { name: "Now", value: stopped });
    if (busy) return e.addFields({ name: "Repair", value: "Working on it." });
    if (repairs) e.addFields({ name: `Repaired${done.length ? ` (${done.length})` : ""}`, value: (done.join(", ") || "Nothing to repair").slice(0, 1000) });
    if (problems.length) e.addFields({ name: "Not repaired", value: problems.join("\n").slice(0, 1000) });
    return e;
  };
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`release:${by}`).setLabel("False alarm: release").setStyle(ButtonStyle.Secondary));
  const posted = await alertStaff(bot, guild, { embeds: [draw(repairs)], components: kind === "quarantine" ? [row] : [], owner: true });
  attack.show = async () => posted?.edit({ embeds: [draw(false)] }).catch(() => undefined);

  const c = bot.store.openCase({ guildId: guild.id, kind: "incident", targetId: by, channelId: null, staffId: bot.client.user.id, reason: "Anti-nuke", detail: countOf(attack.all).slice(0, 900) });
  await repairAll(bot, guild, attack);
  bot.store.finishCase(guild.id, c.number);
}

/** Undoes what the given acts did, as far as Discord allows. */
async function repair(bot: Bot, guild: Guild, events: NukeEvent[]): Promise<Restored> {
  const out: Restored = { done: [], problems: [] };
  const reason = "Ancile: undoing an attack";
  const lost = new Set<string>();
  for (const e of events) {
    const id = e.targetId;
    if (!id) continue;
    try {
      switch (e.kind) {
        case "channelDelete": case "roleDelete": case "emojiDelete":
          lost.add(id);
          break;
        case "channelCreate":
          if (guild.channels.cache.has(id)) await guild.channels.delete(id, reason).then(() => out.done.push("a new channel removed"));
          break;
        case "roleCreate":
          if (guild.roles.cache.has(id)) await guild.roles.delete(id, reason).then(() => out.done.push("a new role removed"));
          break;
        case "ban":
          await guild.bans.remove(id, reason).then(() => out.done.push(`<@${id}> unbanned`));
          break;
        case "webhookCreate": {
          const hook = (await guild.fetchWebhooks()).get(id);
          if (hook) await hook.delete(reason).then(() => out.done.push("a new webhook removed"));
          break;
        }
        case "botAdd":
          await guild.members.kick(id, reason).then(() => out.done.push(`added bot <@${id}> kicked`));
          break;
        case "everyoneGrant": case "dangerousGrant":
          if (!e.before) break;
          if (e.before.startsWith("role:")) await guild.members.removeRole({ user: id, role: e.before.slice(5), reason });
          else await guild.roles.edit(id, { permissions: BigInt(e.before), reason });
          out.done.push("dangerous permissions taken back");
          break;
        default: // Kicks, prunes and deleted webhooks can't be undone.
      }
    } catch (err) {
      out.problems.push(`${e.kind} ${id}: ${errorText(err)}`);
    }
  }
  if (lost.size) {
    // The newest backup may already miss what a slow attacker deleted first, so older ones are searched too.
    for (const b of bot.store.backups(guild.id)) {
      const snap = bot.store.backup(guild.id, b.id);
      const here = new Set([...(snap?.channels ?? []), ...(snap?.roles ?? []), ...(snap?.emojis ?? [])].map((x) => x.id).filter((id) => lost.has(id)));
      if (!snap || !here.size) continue;
      const r = await restore(bot, guild, snap, here);
      out.done.push(...r.done);
      out.problems.push(...r.problems);
      for (const id of here) lost.delete(id);
      if (!lost.size) break;
    }
    if (lost.size) out.problems.push(`${lost.size} deleted item(s) are in no backup.`);
  }
  return out;
}

// --- Joins ---

export async function onJoin(bot: Bot, m: GuildMember): Promise<void> {
  const { guild } = m;
  const s = bot.store.settings(guild.id);
  if (m.user.bot) return;
  if (bot.store.quarantine(guild.id, m.id)) {
    // Leaving and coming back doesn't end a quarantine.
    const { quarantineRoleId } = bot.store.settings(guild.id);
    if (quarantineRoleId) await m.roles.add(quarantineRoleId, "Ancile: still in quarantine").catch(() => undefined);
    await m.timeout(28 * DAY, "Ancile: still in quarantine").catch(() => undefined);
    return;
  }
  const now = Date.now();
  if (s.raid.enabled) {
    const join = { userId: m.id, name: m.user.username, hasAvatar: m.user.avatar !== null, createdAt: m.user.createdTimestamp, at: now };
    const v = bot.raid.record(guild.id, join, s.raid.sensitivity);
    if (v.started) await startRaid(bot, guild, v.act);
    else for (const id of v.act) await raidAct(bot, guild, id);
    if (v.act.includes(m.id)) return;
  }
  const age = now - m.user.createdTimestamp;
  const why = age < s.gate.minAgeHours * 3_600_000 ? `Your account is too new for this server. Try again ${time(Math.ceil((m.user.createdTimestamp + s.gate.minAgeHours * 3_600_000) / 1000), TimestampStyles.RelativeTime)}` : s.gate.needAvatar && !m.user.avatar ? "This server needs you to have a profile picture" : null;
  if (why) {
    await moderate(bot, guild, { by: "bot", targetId: m.id, action: { kind: "kick" }, reason: why });
    return;
  }
  const w = s.welcome;
  if (w.channelId && w.text) {
    const channel = guild.channels.cache.get(w.channelId);
    if (channel?.isTextBased()) await channel.send({ content: w.text.replaceAll("{user}", `<@${m.id}>`).replaceAll("{server}", guild.name).replaceAll("{count}", String(guild.memberCount)), allowedMentions: { users: [m.id] } }).catch(() => undefined);
  }
}

async function raidAct(bot: Bot, guild: Guild, userId: string): Promise<boolean> {
  const { action } = bot.store.settings(guild.id).raid;
  const reason = "Ancile: joined with a raid";
  try {
    if (action === "ban") await guild.bans.create(userId, { reason, deleteMessageSeconds: 3600 });
    else if (action === "kick") await guild.members.kick(userId, reason);
    else await guild.members.edit(userId, { communicationDisabledUntil: Date.now() + DAY, reason });
    return true;
  } catch {
    return false; // left by themselves, most of the time
  }
}

async function startRaid(bot: Bot, guild: Guild, ids: string[]): Promise<void> {
  const s = bot.store.settings(guild.id);
  let paused = "Invites are paused for an hour.";
  await guild.setIncidentActions({ invitesDisabledUntil: new Date(Date.now() + 3_600_000) }).catch((e) => (paused = `I couldn't pause invites: ${errorText(e)}`));
  let done = 0;
  for (const id of ids) if (await raidAct(bot, guild, id)) done++;
  const verb = { kick: "kicked", ban: "banned", timeout: "timed out for a day" }[s.raid.action];
  const c = bot.store.openCase({ guildId: guild.id, kind: "incident", targetId: null, channelId: null, staffId: bot.client.user.id, reason: "Raid: many suspicious accounts joined at once", detail: `${done} of ${ids.length} ${verb}` });
  bot.store.finishCase(guild.id, c.number);
  const embed = new EmbedBuilder()
    .setTitle("Raid: many suspicious accounts joined at once")
    .setColor(RED)
    .setTimestamp()
    .setDescription(`${done} of ${ids.length} ${verb}. ${paused}\nFor the next 10 minutes, more accounts like these get the same. Ordinary members aren't touched.\n\n${ids.slice(0, 30).map((id) => `<@${id}>`).join(" ")}`);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId("raid-end").setLabel("False alarm: end and open invites").setStyle(ButtonStyle.Secondary));
  await alertStaff(bot, guild, { embeds: [embed], components: [row], owner: true });
}

export async function endRaid(bot: Bot, guild: Guild): Promise<void> {
  bot.raid.end(guild.id);
  await guild.setIncidentActions({ invitesDisabledUntil: null });
}

/** For /security: how a member looks to the raid check. */
export const looksSuspicious = (m: GuildMember) =>
  suspicion({ userId: m.id, name: m.user.username, hasAvatar: m.user.avatar !== null, createdAt: m.user.createdTimestamp, at: Date.now() }, []) >= SUSPICIOUS;

// --- Heat ---

export async function onHeat(bot: Bot, message: Message<true>, v: HeatVerdict): Promise<void> {
  const { guild, author } = message;
  const hacked = v.trip === "hacked";
  bot.heat.stop(guild.id, { authorId: author.id, at: message.createdTimestamp }, v.messages);
  const earlier = bot.store.recentCount(guild.id, author.id, "timeout", bot.client.user.id, DAY);
  const out = await moderate(bot, guild, {
    by: "bot",
    targetId: author.id,
    action: { kind: "timeout", ms: hacked ? DAY : spamTimeout(earlier) },
    reason: hacked ? "The same link or file was posted in several channels at once. If that wasn't you, your account may be hacked: change your password." : "Spam",
    evidence: evidenceOf(message, hacked ? "Hacked account" : `Spam: ${v.messages.length} messages in a minute`),
  });
  await deleteMessages(guild, v.messages);
  if (hacked) {
    const embed = new EmbedBuilder()
      .setTitle("Possible hacked account")
      .setColor(AMBER)
      .setTimestamp()
      .setDescription(`<@${author.id}> posted the same link or file in several channels. Their messages were deleted.\n${out.ok ? "They are timed out for a day." : `**I could not time them out:** ${out.why}`}`);
    await alertStaff(bot, guild, { embeds: [embed] });
  }
}

export async function deleteMessages(guild: Guild, list: { id: string; channelId: string }[]): Promise<number> {
  let n = 0;
  for (const [channelId, items] of Map.groupBy(list, (m) => m.channelId)) {
    const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));
    if (!channel?.isTextBased()) continue;
    for (let i = 0; i < items.length; i += 100) {
      const ids = items.slice(i, i + 100).map((m) => m.id);
      try {
        if (ids.length === 1) await channel.messages.delete(ids[0]!).then(() => n++);
        else n += (await channel.bulkDelete(ids, true)).size;
      } catch {
        // Already gone, or no rights in that channel. The count tells.
      }
    }
  }
  return n;
}

// --- Keeping the newest backup fresh ---

const pending = new Map<string, NodeJS.Timeout>();

/** Called when roles or channels change. Waits for quiet, and never copies a server that is being wrecked. */
export function structureChanged(bot: Bot, guild: Guild): void {
  if (!bot.store.settings(guild.id).backups.enabled) return;
  clearTimeout(pending.get(guild.id));
  const t = setTimeout(() => {
    pending.delete(guild.id);
    if ([...open].some(([k, a]) => k.startsWith(`${guild.id}:`) && (a.repairing || a.until > Date.now()))) return structureChanged(bot, guild);
    void saveBackup(bot, guild, "live", "After a change").catch((e) => console.error("Backup failed:", errorText(e)));
  }, 10 * MINUTE);
  t.unref();
  pending.set(guild.id, t);
}

export function sweepSecurity(bot: Bot): void {
  const now = Date.now();
  bot.nuke.sweep(now);
  bot.raid.sweep(now);
  bot.heat.sweep(now);
  for (const [k, a] of open) if (a.until < now && !a.repairing) open.delete(k);
}

