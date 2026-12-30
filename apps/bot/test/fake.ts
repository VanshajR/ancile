import type { Provider } from "@ancile/ai";
import { HeatWatch, NukeWatch, RaidWatch } from "@ancile/core";
import { Store } from "@ancile/db";
import { ChannelType, Collection, DiscordAPIError, PermissionsBitField, type Guild, type GuildMember, type Message, type PermissionResolvable } from "discord.js";
import type { Bot } from "../src/context.ts";
import { readEnv } from "../src/env.ts";
import { Services } from "../src/services.ts";

/** A pretend Discord server, just big enough for the features. Everything done to it is written to `did`. */
export function world(o: { answers?: unknown[] } = {}) {
  const did: string[] = [];
  const posts: { to: string; body: any }[] = [];
  const asked: { system: string; text: string }[] = [];
  const answers = [...(o.answers ?? [])];
  const provider: Provider = {
    name: "fake",
    sees: true,
    async ask(q) {
      asked.push(q);
      if (!answers.length) throw new Error("no answer planned");
      return { text: JSON.stringify(answers.shift()), tokens: 100 };
    },
  };
  let next = 9000;
  const newId = () => String(100_000 + next++);

  const roles = new Collection<string, any>();
  const role = (id: string, name: string, position: number, permissions: PermissionResolvable = []) => {
    const r: any = { id, name, position, guild, managed: false, tags: null, colors: { primaryColor: 0 }, hoist: false, mentionable: false, permissions: new PermissionsBitField(permissions), members: new Collection() };
    r.setPermissions = async (p: PermissionsBitField) => (did.push(`permissions ${id} ${p.bitfield}`), (r.permissions = new PermissionsBitField(p.bitfield)));
    r.delete = async () => void did.push(`delete role ${id}`);
    roles.set(id, r);
    return r;
  };

  const members = new Collection<string, any>();
  const guild: any = {
    id: "10000", name: "Test", ownerId: "20000", available: true, memberCount: 5, features: [], vanityURLCode: null,
    maximumBitrate: 96_000, verificationLevel: 1, explicitContentFilter: 0, defaultMessageNotifications: 0, systemChannelId: null, afkChannelId: null, afkTimeout: 300,
    emojis: { cache: new Collection(), create: async (o: any) => { did.push(`create emoji ${o.name} ${o.attachment}`); const e = { id: newId(), name: o.name, toString: () => `<:${o.name}:1>` }; guild.emojis.cache.set(e.id, e); return e; } }, stickers: { cache: new Collection(), create: async (o: any) => { did.push(`create sticker ${o.name} ${o.file.name} ${o.file.attachment}`); const e = { id: newId(), name: o.name }; guild.stickers.cache.set(e.id, e); return e; } }, voiceStates: { cache: new Collection() },
    scheduledEvents: { cache: new Collection(), create: async (o: any) => (did.push(`create event ${o.name}`), { id: newId(), url: "https://discord.test/e" }), delete: async (id: string) => void did.push(`delete event ${id}`) },
    edit: async (o: any) => void did.push(`edit server ${Object.keys(o).filter((k) => k !== "reason").join(",")}`),
    setIncidentActions: async (a: any) => void did.push(a.invitesDisabledUntil ? "invites paused" : "invites open"),
    roles: {
      cache: roles, get everyone() { return roles.get("10000"); }, fetch: async () => roles,
      create: async (o: any) => (did.push(`create role ${o.name}`), role(newId(), o.name, 1, o.permissions)),
      setPositions: async (list: { role: string; position: number }[]) => { for (const x of list) roles.get(x.role).position = x.position; },
    },
    channels: {
      cache: new Collection(), fetch: async (id?: string) => (id ? (guild.channels.cache.get(id) ?? null) : guild.channels.cache),
      delete: async (id: string) => (did.push(`delete channel ${id}`), guild.channels.cache.delete(id)),
      create: async (o: any) => {
        did.push(`create channel ${o.name}`);
        const c = channel(newId(), o.name);
        c.parentId = o.parent ?? null;
        for (const x of o.permissionOverwrites ?? []) c.permissionOverwrites.cache.set(x.id, { id: x.id, type: x.type, allow: new PermissionsBitField(x.allow), deny: new PermissionsBitField(x.deny) });
        return c;
      },
    },
    invites: { cache: new Collection(), fetch: async () => guild.invites.cache, delete: async (code: string) => void did.push(`delete invite ${code}`) },
    bans: { create: async (id: string) => did.push(`ban ${id}`), remove: async (id: string) => did.push(`unban ${id}`) },
    members: {
      cache: members,
      get me() { return members.get("30000"); },
      fetchMe: async () => members.get("30000"),
      fetch: async (x: any) => {
        const m = members.get(typeof x === "string" ? x : x.user);
        if (!m) throw new DiscordAPIError({ code: 10007, message: "Unknown Member" } as any, 10007, 404, "GET", "", {} as any);
        return m;
      },
      kick: async (id: string) => did.push(`kick ${id}`),
      edit: async (id: string, e: any) => did.push(`${e.communicationDisabledUntil ? "timeout" : "untimeout"} ${id}`),
    },
  };
  role("10000", "@everyone", 0, ["ViewChannel", "SendMessages", "ReadMessageHistory"]);

  const member = (id: string, name: string, roleIds: string[] = [], bot = false) => {
    const cache = new Collection<string, any>([["10000", roles.get("10000")], ...roleIds.map((r) => [r, roles.get(r)] as [string, any])]);
    const m: any = {
      id, guild, displayName: name, user: { id, username: name, bot, createdAt: new Date(0), createdTimestamp: 0, avatar: "x" },
      roles: {
        cache,
        get highest() { return [...cache.values()].sort((a, b) => b.position - a.position)[0]; },
        add: async (r: any) => { for (const x of [r].flat()) { did.push(`add ${x} to ${id}`); cache.set(x, roles.get(x)); } },
        set: async (r: any) => { did.push(`only ${[...r.keys()].join(",") || "nothing"} for ${id}`); for (const x of [...cache.keys()]) if (x !== "10000" && !r.has(x)) cache.delete(x); },
        remove: async (r: any) => { for (const x of [r].flat()) { did.push(`remove ${x} from ${id}`); cache.delete(x); } },
      },
      nickname: null,
      setNickname: async (n: string | null) => { did.push(`nickname ${id} ${n}`); m.nickname = n; },
      edit: async (e: any) => { const v = guild.voiceStates.cache.get(id); if ("mute" in e) v.serverMute = e.mute; if ("deaf" in e) v.serverDeaf = e.deaf; did.push(`voice ${id} mute=${e.mute} deaf=${e.deaf}`); },
      get voice() {
        const v = guild.voiceStates.cache.get(id);
        return { ...v, disconnect: async () => { did.push(`disconnect ${id}`); guild.voiceStates.cache.delete(id); }, setChannel: async (c: string) => { did.push(`move ${id} to ${c}`); v.channelId = c; } };
      },
      timeout: async (ms: number | null) => did.push(`${ms ? "timeout" : "untimeout"} ${id}`),
      get permissions() {
        const p = new PermissionsBitField([...cache.values()].map((r) => r.permissions.bitfield));
        return id === guild.ownerId || p.has("Administrator", false) ? new PermissionsBitField(PermissionsBitField.All) : p;
      },
    };
    members.set(id, m);
    return m as GuildMember;
  };

  const channel = (id: string, name: string, hiddenFrom: string[] = []) => {
    const messages = new Collection<string, any>();
    const c: any = {
      id, name, guild, type: ChannelType.GuildText, nsfw: false, parentId: null, topic: null, rawPosition: 0, lastMessageId: null, rateLimitPerUser: 0,
      isThread: () => false, isTextBased: () => true, isVoiceBased: () => false, permissionOverwrites: { cache: new Collection(), edit: async (who: string, o: any) => { did.push(`access ${id} ${who} ${JSON.stringify(o)}`); c.permissionOverwrites.cache.set(who, { id: who, allow: new PermissionsBitField(Object.keys(o).filter((k) => o[k] === true) as any), deny: new PermissionsBitField(Object.keys(o).filter((k) => o[k] === false) as any) }); } },
      permissionsFor: (who: any) => {
        const p = who.user ? who.permissions : who.permissions;
        return hiddenFrom.includes(who.id) ? new PermissionsBitField(p.bitfield & ~PermissionsBitField.Flags.ViewChannel) : p;
      },
      messages: {
        cache: messages,
        fetch: async (x: any) => {
          if (typeof x !== "string") return new Collection([...messages.entries()].reverse());
          if (!messages.has(x)) throw new Error("Unknown Message");
          return messages.get(x);
        },
        delete: async (x: string) => (did.push(`delete message ${x}`), messages.delete(x)),
        pin: async (x: string) => void did.push(`pin ${x}`), unpin: async (x: string) => void did.push(`unpin ${x}`),
      },
      createInvite: async () => (did.push(`invite ${id}`), { code: "abc", url: "https://discord.gg/abc" }),
      bulkDelete: async (ids: string[]) => { for (const x of ids) { did.push(`delete message ${x}`); messages.delete(x); } return { size: ids.length }; },
      setRateLimitPerUser: async (n: number) => { did.push(`slowmode ${id} ${n}`); c.rateLimitPerUser = n; },
      send: async (body: any) => { posts.push({ to: id, body }); return { id: newId(), url: "https://discord.test/m", edit: async () => undefined }; },
    };
    guild.channels.cache.set(id, c);
    return c;
  };

  const voice = (id: string, name: string, who: string[] = [], hiddenFrom: string[] = []) => {
    const c = channel(id, name, hiddenFrom);
    Object.assign(c, { type: ChannelType.GuildVoice, userLimit: 0, isVoiceBased: () => true });
    for (const u of who) guild.voiceStates.cache.set(u, { id: u, channelId: id, serverMute: false, serverDeaf: false });
    return c;
  };
  const thread = (id: string, name: string, isPrivate = false, who: string[] = []) => {
    const c = channel(id, name);
    Object.assign(c, { type: isPrivate ? ChannelType.PrivateThread : ChannelType.PublicThread, isThread: () => true, parentId: "50001", archived: false, locked: false, members: { cache: new Collection(who.map((u) => [u, {}])) }, delete: async () => void did.push(`delete thread ${id}`) });
    return c;
  };

  const message = (c: any, by: GuildMember, content: string, extra: object = {}): Message<true> => {
    const id = newId();
    const edits: any[] = [];
    const m: any = {
      id, guild, guildId: guild.id, channel: c, channelId: c.id, content, author: by.user, member: by, attachments: new Collection(), createdTimestamp: Date.now(), system: false, webhookId: null, reference: null,
      mentions: { users: new Collection(), roles: new Collection(), everyone: false, repliedUser: null }, inGuild: () => true, edits,
      delete: async () => { if (!c.messages.cache.delete(id)) throw new Error("Unknown Message"); did.push(`delete message ${id}`); },
      reply: async (body: any) => { edits.push(body); return m.replyMessage; },
      replyMessage: { press: null as string | null, edit: async (body: any) => { edits.push(body); return m.replyMessage; }, awaitMessageComponent: async () => { if (!m.replyMessage.press) throw new Error("time"); return { customId: m.replyMessage.press, user: by.user, deferUpdate: async () => undefined }; } },
      ...extra,
    };
    c.messages.cache.set(id, m);
    c.lastMessageId = id;
    return m;
  };

  const store = new Store(":memory:");
  const env = readEnv({ DISCORD_TOKEN: "t", SCAM_LIST: "off" });
  const client: any = {
    user: { id: "30000" },
    guilds: { cache: new Collection([[guild.id, guild]]) },
    users: { send: async (id: string, body: any) => { posts.push({ to: `dm ${id}`, body }); return { delete: async () => undefined }; } },
  };
  guild.client = client;
  const services = new Services(env, store, o.answers ? { judge: provider, operator: provider } : { judge: null, operator: null });
  const bot: Bot = { client, store, env, nuke: new NukeWatch(), raid: new RaidWatch(), heat: new HeatWatch(), services };

  role("40001", "Bot", 50, ["Administrator"]);
  role("40002", "Admin", 30, ["Administrator"]);
  role("40003", "Mod", 20, ["ManageMessages", "ModerateMembers", "KickMembers"]);
  role("40004", "Gamer", 5);
  role("40005", "Artist", 4);
  const people = {
    owner: member("20000", "owner"), me: member("30000", "ancile", ["40001"], true), admin: member("20001", "admin", ["40002"]),
    mod: member("20002", "mod", ["40003"]), mod2: member("20003", "mod2", ["40003"]), ann: member("20004", "ann"), bob: member("20005", "bob"),
  };
  const general = channel("50001", "general");
  const alerts = channel("50002", "alerts");
  const secret = channel("50003", "secret", ["20002"]);
  store.saveSettings(guild.id, { alertChannelId: alerts.id });
  const embeds = () => posts.flatMap((p) => (p.body.embeds ?? []).map((e: any) => ({ to: p.to, ...e.data })));
  return { bot, store, guild: guild as Guild, did, posts, embeds, asked, answers, role, member, channel, voice, thread, message, general, alerts, secret, ...people };
}
