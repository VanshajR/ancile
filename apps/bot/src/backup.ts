import { type Snapshot } from "@ancile/core";
import type { BackupKind } from "@ancile/db";
import { ChannelType, PermissionFlagsBits, type AnyThreadChannel, type CategoryChannel, type Guild, type GuildBasedChannel, type GuildChannel, type GuildChannelCreateOptions, type OverwriteData } from "discord.js";
import { errorText, inOrder, type Bot } from "./context.ts";

/** Kinds that can be made again. Threads go with their channel and can't. */
const CHANNEL_TYPES: number[] = [ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildCategory, ChannelType.GuildAnnouncement, ChannelType.GuildStageVoice, ChannelType.GuildForum, ChannelType.GuildMedia];
const MAX_EMOJI_BYTES = 512 * 1024;

export async function takeSnapshot(guild: Guild): Promise<Snapshot> {
  if (guild.members.cache.size < guild.memberCount) await guild.members.fetch().catch((e) => console.error(`Backup of ${guild.id}: member list incomplete:`, errorText(e)));
  const channels = guild.channels.cache.filter((c): c is Exclude<GuildBasedChannel, AnyThreadChannel> => CHANNEL_TYPES.includes(c.type) && !c.isThread());
  return {
    version: 1,
    server: {
      name: guild.name,
      verificationLevel: guild.verificationLevel,
      contentFilter: guild.explicitContentFilter,
      notifications: guild.defaultMessageNotifications,
      systemChannelId: guild.systemChannelId,
      afkChannelId: guild.afkChannelId,
      afkTimeout: guild.afkTimeout,
    },
    roles: guild.roles.cache.map((r) => ({
      id: r.id, name: r.name, color: r.colors.primaryColor, hoist: r.hoist, mentionable: r.mentionable, permissions: String(r.permissions.bitfield), position: r.position, managed: r.managed,
    })),
    channels: channels.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      parentId: c.parentId,
      position: c.rawPosition,
      topic: "topic" in c ? ((c.topic as string | null) ?? null) : null,
      nsfw: "nsfw" in c ? Boolean(c.nsfw) : false,
      slowmode: "rateLimitPerUser" in c ? Number(c.rateLimitPerUser ?? 0) : 0,
      bitrate: "bitrate" in c ? Number(c.bitrate) : null,
      userLimit: "userLimit" in c ? Number(c.userLimit) : null,
      overwrites: c.permissionOverwrites.cache.map((o) => ({ id: o.id, type: o.type, allow: String(o.allow.bitfield), deny: String(o.deny.bitfield) })),
    })),
    emojis: guild.emojis.cache.map((e) => ({ id: e.id, name: e.name ?? "emoji", animated: e.animated ?? false })),
    members: Object.fromEntries(
      guild.members.cache.map((m) => [m.id, m.roles.cache.filter((r) => r.id !== guild.id && !r.managed).map((r) => r.id)] as const).filter(([, roles]) => roles.length),
    ),
  };
}

export async function saveBackup(bot: Bot, guild: Guild, kind: BackupKind, note = ""): Promise<number> {
  const id = bot.store.addBackup(guild.id, kind, note, await takeSnapshot(guild));
  // A deleted emoji's picture can't be relied on afterwards, so it is kept from the first backup on.
  for (const e of guild.emojis.cache.values()) {
    if (bot.store.emojiImage(guild.id, e.id)) continue;
    try {
      const res = await fetch(e.imageURL(), { signal: AbortSignal.timeout(10_000) });
      const data = new Uint8Array(await res.arrayBuffer());
      if (res.ok && data.length <= MAX_EMOJI_BYTES) bot.store.saveEmojiImage(guild.id, e.id, data);
    } catch (err) {
      console.error(`Backup of ${guild.id}: couldn't copy emoji ${e.id}:`, errorText(err));
    }
  }
  return id;
}

export interface Restored {
  done: string[];
  problems: string[];
}

/**
 * Puts things back as they were. It never deletes anything that was added since.
 * `only` limits it to those ids; without it, server settings and changed items are put back too.
 */
export function restore(bot: Bot, guild: Guild, from: Snapshot, only?: ReadonlySet<string>): Promise<Restored> {
  return inOrder(`restore:${guild.id}`, () => restoreNow(bot, guild, from, only));
}

async function restoreNow(bot: Bot, guild: Guild, snap: Snapshot, only?: ReadonlySet<string>): Promise<Restored> {
  const out: Restored = { done: [], problems: [] };
  const reason = "Ancile: restoring from a backup";
  const me = await guild.members.fetchMe({ force: true });
  const mine = me.permissions.has(PermissionFlagsBits.Administrator) ? ~0n : me.permissions.bitfield;
  const top = me.roles.highest.position;
  const wanted = (id: string) => !only || only.has(id);
  const attempt = async (what: string, work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (e) {
      out.problems.push(`${what}: ${errorText(e)}`);
      return false;
    }
  };

  // Old id > new id, for what this run makes again.
  const made = new Map<string, string>();
  const now = (id: string) => made.get(id) ?? id;
  const remember = (oldId: string, newId: string) => {
    made.set(oldId, newId);
    bot.store.remap(guild.id, oldId, newId);
  };

  await guild.roles.fetch();
  const newRoles = new Set<string>();
  for (const r of [...snap.roles].sort((a, b) => a.position - b.position)) {
    if (r.managed || !wanted(r.id)) continue;
    const have = guild.roles.cache.get(r.id);
    const permissions = BigInt(r.permissions) & mine;
    if (permissions !== BigInt(r.permissions)) out.problems.push(`Role ${r.name}: I can only give permissions that I have myself, so some are missing.`);
    if (r.id === guild.id) {
      if (have && have.permissions.bitfield !== permissions && (await attempt("@everyone", () => have.setPermissions(permissions, reason)))) out.done.push("Permissions of @everyone");
      continue;
    }
    const look = { name: r.name, colors: { primaryColor: r.color }, hoist: r.hoist, mentionable: r.mentionable, permissions, reason };
    if (!have) {
      await attempt(`Role ${r.name}`, async () => {
        const role = await guild.roles.create(look);
        remember(r.id, role.id);
        newRoles.add(role.id);
        out.done.push(`Role ${r.name}`);
      });
    } else if (have.position < top) {
      const differs = have.name !== r.name || have.colors.primaryColor !== r.color || have.hoist !== r.hoist || have.mentionable !== r.mentionable || have.permissions.bitfield !== permissions;
      if (differs && (await attempt(`Role ${r.name}`, () => have.edit(look)))) out.done.push(`Role ${r.name} (changed back)`);
    }
  }
  if (newRoles.size) {
    await attempt("Role order", async () => {
      // New roles share one position with others, sometimes with mine, until something is moved. Moving one to the bottom makes Discord count properly.
      await guild.roles.setPositions([{ role: [...newRoles][0]!, position: 1 }]);
      const roles = await guild.roles.fetch();
      const limit = roles.get(me.roles.highest.id)?.position ?? top;
      const was = new Map(snap.roles.map((r) => [now(r.id), r.position]));
      // The others keep their order. Each new role goes right above the ones it used to be above.
      const order = [...roles.values()].filter((r) => r.id !== guild.id && r.position < limit && !newRoles.has(r.id)).sort((a, b) => a.position - b.position).map((r) => r.id);
      for (const id of [...newRoles].sort((a, b) => was.get(a)! - was.get(b)!)) order.splice(order.findLastIndex((x) => (was.get(x) ?? Infinity) < was.get(id)!) + 1, 0, id);
      await guild.roles.setPositions(order.map((role, n) => ({ role, position: n + 1 })));
    });
  }

  await guild.channels.fetch();
  const inTree = [...snap.channels].sort((a, b) => Number(b.type === ChannelType.GuildCategory) - Number(a.type === ChannelType.GuildCategory) || a.position - b.position);
  for (const c of inTree) {
    if (!wanted(c.id) && !guild.channels.cache.has(c.id)) continue;
    const overwrites = c.overwrites
      .map((o) => ({ ...o, id: now(o.id) }))
      .filter((o) => o.type === 1 || guild.roles.cache.has(o.id))
      .map((o) => ({ id: o.id, type: o.type, allow: BigInt(o.allow) & mine, deny: BigInt(o.deny) & mine }) as OverwriteData);
    const parent = c.parentId ? now(c.parentId) : null;
    const have = guild.channels.cache.get(c.id) as GuildChannel | undefined;
    const look = {
      name: c.name,
      parent: parent && guild.channels.cache.has(parent) ? (parent as unknown as CategoryChannel) : null,
      permissionOverwrites: overwrites,
      ...(c.topic !== null && { topic: c.topic }),
      ...(c.type !== ChannelType.GuildCategory && { nsfw: c.nsfw, rateLimitPerUser: c.slowmode }),
      ...(c.bitrate !== null && { bitrate: Math.min(c.bitrate, guild.maximumBitrate) }),
      ...(c.userLimit !== null && { userLimit: c.userLimit }),
      reason,
    };
    if (have && !wanted(c.id)) {
      // It survived, but lost its place in a deleted category, or what a deleted role could do in it.
      const lost = overwrites.filter((o) => newRoles.has(o.id as string) && !have.permissionOverwrites.cache.has(o.id as string));
      const moved = c.parentId !== null && made.has(c.parentId) && have.parentId === null;
      if (!lost.length && !moved) continue;
      const change = { ...(lost.length && { permissionOverwrites: [...have.permissionOverwrites.cache.values(), ...lost] }), ...(moved && { parent, position: c.position }), lockPermissions: false, reason };
      if (await attempt(`Channel ${c.name}`, () => have.edit(change as Parameters<GuildChannel["edit"]>[0]))) out.done.push(`Channel ${c.name} (${moved ? "place" : "permissions"})`);
      continue;
    }
    if (!have) {
      await attempt(`Channel ${c.name}`, async () => {
        const channel = await guild.channels.create({ ...look, type: c.type, position: c.position } as GuildChannelCreateOptions);
        remember(c.id, channel.id);
        out.done.push(`Channel ${c.name}`);
      });
    } else if (!only) {
      const current = (id: string) => have.permissionOverwrites.cache.get(id);
      const differs =
        have.name !== c.name ||
        (have.parentId ?? null) !== parent ||
        ("topic" in have && ((have.topic as string | null) ?? null) !== c.topic) ||
        overwrites.length !== have.permissionOverwrites.cache.size ||
        overwrites.some((o) => current(o.id as string)?.allow.bitfield !== o.allow || current(o.id as string)?.deny.bitfield !== o.deny);
      if (differs && (await attempt(`Channel ${c.name}`, () => have.edit(look as Parameters<GuildChannel["edit"]>[0])))) out.done.push(`Channel ${c.name} (changed back)`);
    }
  }

  for (const e of snap.emojis) {
    if (!wanted(e.id) || guild.emojis.cache.has(e.id)) continue;
    const image = bot.store.emojiImage(guild.id, e.id);
    if (!image) {
      out.problems.push(`Emoji ${e.name}: I have no copy of its picture.`);
      continue;
    }
    await attempt(`Emoji ${e.name}`, async () => {
      const emoji = await guild.emojis.create({ name: e.name, attachment: Buffer.from(image), reason });
      remember(e.id, emoji.id);
      bot.store.saveEmojiImage(guild.id, emoji.id, image);
      out.done.push(`Emoji ${e.name}`);
    });
  }

  if (!only) {
    const s = snap.server;
    const channel = (id: string | null) => (id && guild.channels.cache.has(now(id)) ? now(id) : null);
    if (guild.name !== s.name || guild.verificationLevel !== s.verificationLevel || guild.explicitContentFilter !== s.contentFilter || guild.systemChannelId !== channel(s.systemChannelId)) {
      const ok = await attempt("Server settings", () =>
        guild.edit({
          name: s.name, verificationLevel: s.verificationLevel, explicitContentFilter: s.contentFilter, defaultMessageNotifications: s.notifications,
          systemChannel: channel(s.systemChannelId), afkChannel: channel(s.afkChannelId), afkTimeout: s.afkTimeout as 60, reason,
        }),
      );
      if (ok) out.done.push("Server settings");
    }
  }

  // Last, because it is one request per person.
  if (newRoles.size) {
    let given = 0;
    for (const [userId, had] of Object.entries(snap.members)) {
      const back = had.map(now).filter((r) => newRoles.has(r));
      if (!back.length || bot.store.quarantine(guild.id, userId)) continue;
      const m = guild.members.cache.get(userId);
      if (m && (await attempt(`Roles of ${m.user.username}`, () => m.roles.add(back, reason)))) given++;
    }
    if (given) out.done.push(`Roles given back to ${given} member${given === 1 ? "" : "s"}`);
  }
  return out;
}

export function describeRestore(r: Restored, max = 900): string {
  const list = (items: string[]) => {
    const text = items.map((x) => `- ${x}`).join("\n");
    return text.length > max ? `${text.slice(0, max - 30).replace(/\n[^\n]*$/, "")}\n- and more` : text;
  };
  return [r.done.length ? `**Put back (${r.done.length})**\n${list(r.done)}` : "Nothing needed putting back.", r.problems.length ? `**Not done (${r.problems.length})**\n${list(r.problems)}` : ""].filter(Boolean).join("\n");
}
