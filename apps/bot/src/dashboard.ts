import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { CAPABILITIES, capabilityNames, EVERY_LEVEL, settingsSchema, type Capability, type Settings } from "@ancile/core";
import { ChannelType, PermissionFlagsBits, type Guild, type GuildMember } from "discord.js";
import { check, logAccess } from "./access.ts";
import { errorText, type Bot } from "./context.ts";
import { caseTitle } from "./discord.ts";

/**
 * The bot's side of the web dashboard. It listens on a private address only: the dashboard's server signs people in with
 * Discord and passes on who they are, together with a shared secret. Every request is checked here again, against Discord's
 * permissions and the server's staff levels, exactly like a command.
 */

type Perm = keyof typeof PermissionFlagsBits;
interface Section { keys: (keyof Settings)[]; perm: Perm; cap: Capability | null; label: string }

export const SECTIONS: Record<string, Section> = {
  general: { keys: ["logChannelId", "alertChannelId", "dmMembers", "welcome"], perm: "ManageGuild", cap: "server", label: "General" },
  security: { keys: ["antinuke", "raid", "gate", "heat", "backups", "verifyRoleId"], perm: "ManageGuild", cap: "security", label: "Security" },
  automod: { keys: ["automod"], perm: "ManageGuild", cap: "automod", label: "Automod" },
  ai: { keys: ["ai"], perm: "ManageGuild", cap: "ai.settings", label: "AI" },
  // Staff levels: only the owner and administrators, so nobody can raise their own.
  access: { keys: ["access"], perm: "Administrator", cap: null, label: "Staff levels" },
};

const isOwner = (m: GuildMember) => m.guild.ownerId === m.id;
const hasPerm = (m: GuildMember, p: Perm) => isOwner(m) || m.permissions.has(PermissionFlagsBits.Administrator) || m.permissions.has(PermissionFlagsBits[p]);

export function canEdit(bot: Bot, m: GuildMember, name: string): string | null {
  const s = SECTIONS[name];
  if (!s) return "There is no such part.";
  if (!hasPerm(m, s.perm)) return `You need Discord's ${s.perm === "ManageGuild" ? "Manage Server" : s.perm} permission for that.`;
  if (s.cap) {
    const v = check(bot, m, s.cap);
    if (!v.ok) return v.why;
  }
  return null;
}

export function canReadCases(bot: Bot, m: GuildMember): boolean {
  return hasPerm(m, "ModerateMembers") && check(bot, m, "records.read").ok;
}

/** What this person may see and change on one server. Null when nothing. */
export function rightsOf(bot: Bot, m: GuildMember): { edit: string[]; cases: boolean } | null {
  const edit = Object.keys(SECTIONS).filter((n) => canEdit(bot, m, n) === null);
  const cases = canReadCases(bot, m);
  return edit.length || cases ? { edit, cases } : null;
}

async function memberOf(guild: Guild, userId: string): Promise<GuildMember | null> {
  return guild.members.fetch({ user: userId, force: true }).catch(() => null);
}

const icon = (g: Guild) => g.iconURL({ size: 128, extension: "png" });

export async function listGuilds(bot: Bot, userId: string) {
  const out = [];
  for (const g of bot.client.guilds.cache.values()) {
    const m = await memberOf(g, userId);
    const rights = m && rightsOf(bot, m);
    if (rights) out.push({ id: g.id, name: g.name, icon: icon(g), ...rights });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function guildView(bot: Bot, g: Guild, m: GuildMember) {
  const rights = rightsOf(bot, m)!;
  const s = bot.store.settings(g.id);
  const week = 7 * 86_400_000;
  return {
    id: g.id, name: g.name, icon: icon(g), members: g.memberCount, ...rights,
    you: { id: m.id, owner: isOwner(m), admin: m.permissions.has(PermissionFlagsBits.Administrator) },
    settings: { ...s, trustedIds: s.trustedIds },
    channels: g.channels.cache.filter((c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement)
      .sort((a, b) => ("rawPosition" in a && "rawPosition" in b ? a.rawPosition - b.rawPosition : 0))
      .map((c) => ({ id: c.id, name: c.name })),
    roles: [...g.roles.cache.values()].filter((r) => r.id !== g.id && !r.managed).sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.colors.primaryColor })),
    abilities: capabilityNames.map((c) => ({ id: c, label: CAPABILITIES[c], everyLevel: EVERY_LEVEL.has(c) })),
    sections: Object.fromEntries(Object.entries(SECTIONS).map(([k, v]) => [k, v.label])),
    week: {
      actions: bot.store.caseCounts(g.id, week, bot.client.user.id),
      cards: bot.store.cardCounts(g.id, week),
      aiTokensToday: bot.store.tokensToday(g.id),
    },
    backups: bot.store.backups(g.id).slice(0, 10),
  };
}

export function casesView(bot: Bot, g: Guild, before: number | null) {
  return bot.store.recentCases(g.id, before, 25).map((c) => ({
    number: c.number, what: caseTitle(c), kind: c.kind, targetId: c.targetId, staffId: c.staffId, byBot: c.staffId === bot.client.user.id,
    reason: c.reason, detail: c.detail, status: c.status, createdAt: c.createdAt,
  }));
}

/** Otherwise a hacked admin would simply switch the protection off first. For the dashboard and for requests. */
export const ownerOnly = (m: GuildMember, now: Settings, next: Settings): string | null =>
  now.antinuke.enabled && !next.antinuke.enabled && !isOwner(m) ? "Only the server owner can turn anti-nuke off." : null;

/** Saves one part. Only the fields of that part are taken; the rest of the body is ignored. */
export async function saveSection(bot: Bot, g: Guild, m: GuildMember, name: string, body: unknown): Promise<Settings> {
  const no = canEdit(bot, m, name);
  if (no) throw new HttpError(403, no);
  if (!body || typeof body !== "object") throw new HttpError(400, "Nothing to save.");
  const section = SECTIONS[name]!;
  const change: Record<string, unknown> = {};
  for (const k of section.keys) if (k in body) change[k] = (body as Record<string, unknown>)[k];
  const current = bot.store.settings(g.id);
  const check = settingsSchema.safeParse({ ...current, ...change });
  if (!check.success) throw new HttpError(400, `That isn't valid: ${check.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  const next = check.data;
  const owner = ownerOnly(m, current, next);
  if (owner) throw new HttpError(403, owner);
  // The role is handed out by the bot, so it has to pass the checks of /verification post; here it can only be switched off.
  if (next.verifyRoleId !== current.verifyRoleId && next.verifyRoleId !== null) throw new HttpError(400, "Choose the verification role with /verification post in Discord. Here it can only be turned off.");
  if (name === "access" && next.access.enabled && !next.access.levels.some((l) => l.roleIds.length)) {
    throw new HttpError(400, "Give at least one level a role before turning staff levels on, or every staff member would lose access.");
  }
  const saved = bot.store.saveSettings(g.id, Object.fromEntries(section.keys.map((k) => [k, next[k]])) as never);
  await logAccess(bot, g, `<@${m.id}> changed ${section.label} on the dashboard.`);
  return saved;
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const SNOWFLAKE = /^\d{5,20}$/;

function same(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64_000) throw new HttpError(413, "Too much at once.");
    parts.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8") || "null");
  } catch {
    throw new HttpError(400, "That isn't JSON.");
  }
}

export async function handle(bot: Bot, secret: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    if (!same(String(req.headers["x-ancile-secret"] ?? ""), secret)) throw new HttpError(401, "Not allowed.");
    const userId = String(req.headers["x-ancile-user"] ?? "");
    if (!SNOWFLAKE.test(userId)) throw new HttpError(401, "Not signed in.");
    const url = new URL(req.url ?? "/", "http://x");
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] !== "api") throw new HttpError(404, "Not found.");
    if (parts.length === 2 && parts[1] === "guilds" && req.method === "GET") return send(200, await listGuilds(bot, userId));
    if (parts[1] !== "guilds" || !SNOWFLAKE.test(parts[2] ?? "")) throw new HttpError(404, "Not found.");
    const g = bot.client.guilds.cache.get(parts[2]!);
    const m = g && (await memberOf(g, userId));
    if (!g || !m || !rightsOf(bot, m)) throw new HttpError(404, "That server isn't one you can manage with Ancile.");
    if (parts.length === 3 && req.method === "GET") return send(200, await guildView(bot, g, m));
    if (parts.length === 4 && parts[3] === "cases" && req.method === "GET") {
      if (!canReadCases(bot, m)) throw new HttpError(403, "Your level can't read cases.");
      const before = Number(url.searchParams.get("before")) || null;
      return send(200, casesView(bot, g, before));
    }
    if (parts.length === 5 && parts[3] === "settings" && req.method === "PUT") {
      const saved = await saveSection(bot, g, m, parts[4]!, await readBody(req));
      return send(200, { settings: saved });
    }
    throw new HttpError(404, "Not found.");
  } catch (e) {
    if (e instanceof HttpError) return send(e.status, { error: e.message });
    console.error("Dashboard request failed:", errorText(e));
    send(500, { error: "Something went wrong. Nothing may have been saved." });
  }
}

export function startDashboard(bot: Bot, o: { port: number; host: string; secret: string }): () => void {
  const server: Server = createServer((req, res) => void handle(bot, o.secret, req, res));
  server.listen(o.port, o.host, () => console.log(`Dashboard connection listening on ${o.host}:${o.port}.`));
  server.on("error", (e) => console.error("Dashboard connection failed:", errorText(e)));
  return () => server.close();
}
