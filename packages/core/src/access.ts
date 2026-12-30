import { z } from "zod";

/**
 * Ancile's own staff levels. They can only narrow what Discord's permissions already allow, never widen it:
 * every action still needs the Discord permission it always needed. Off until a server turns it on.
 */
export const CAPABILITIES = {
  warn: "Warn",
  timeout: "Time out and end timeouts",
  kick: "Kick",
  ban: "Ban and unban",
  quarantine: "Quarantine and release",
  voice: "Move, disconnect, mute and deafen in voice",
  nicknames: "Change nicknames",
  emoji: "Add, rename and delete emoji",
  messages: "Delete messages, /purge",
  channels: "Lock, slow mode, change channels, post as the bot",
  roles: "Give and take roles, change roles, role menus",
  review: "Decide AI and report cards",
  appeals: "Decide appeals",
  "records.read": "Read cases and notes",
  "records.write": "Write notes, change case reasons",
  "ai.ask": "Ask the bot to do things (tag it)",
  "ai.settings": "AI settings and AI rules",
  automod: "Automod settings",
  security: "Anti-nuke, anti-raid, verification, lockdown",
  backups: "Backups and restores",
  server: "/setup, welcome messages, dashboard settings",
} as const;

export type Capability = keyof typeof CAPABILITIES;
export const capabilityNames = Object.keys(CAPABILITIES) as Capability[];

/** Without a choice, everyday moderation is open to every level and the rest only to the top one. */
export const EVERY_LEVEL: ReadonlySet<Capability> = new Set<Capability>(["warn", "timeout", "voice", "nicknames", "messages", "review", "records.read", "records.write"]);

const snowflake = z.string().regex(/^\d{5,20}$/);
const levelId = z.string().regex(/^[a-z0-9-]{1,24}$/);

export const accessSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Lowest first. A member's level is the highest one any of their roles is in. */
    levels: z
      .array(
        z.object({
          id: levelId,
          name: z.string().min(1).max(40),
          roleIds: z.array(snowflake).max(25).default([]),
          /** Requests to the bot per person per day. 0 = no own limit, only the server's. */
          aiPerDay: z.number().int().min(0).max(1000).default(0),
        }),
      )
      .max(10)
      .default([]),
    /** The lowest level that may use each ability. Missing = the default above. */
    grants: z.partialRecord(z.enum(capabilityNames as [Capability, ...Capability[]]), levelId).default({}),
  })
  .prefault({});

export type Access = z.infer<typeof accessSchema>;

export interface AccessWho {
  isOwner: boolean;
  /** Has Discord's Administrator permission. */
  isAdmin: boolean;
  roleIds: readonly string[];
}

export type AccessVerdict = { ok: true; level: number | null; aiPerDay: number } | { ok: false; why: string };

/** Index of the member's level, or -1 for none. */
export function levelOf(a: Access, roleIds: readonly string[]): number {
  for (let n = a.levels.length - 1; n >= 0; n--) if (a.levels[n]!.roleIds.some((r) => roleIds.includes(r))) return n;
  return -1;
}

/** Index of the lowest level that may use this. */
export function neededLevel(a: Access, cap: Capability): number {
  const chosen = a.grants[cap];
  const at = chosen ? a.levels.findIndex((l) => l.id === chosen) : -1;
  if (at >= 0) return at;
  return EVERY_LEVEL.has(cap) ? 0 : a.levels.length - 1;
}

export function mayUse(a: Access, who: AccessWho, cap: Capability): AccessVerdict {
  if (!a.enabled || !a.levels.length || who.isOwner || who.isAdmin) return { ok: true, level: null, aiPerDay: 0 };
  const have = levelOf(a, who.roleIds);
  if (have < 0) return { ok: false, why: "You don't have a staff level in Ancile here. An administrator can give your role one with /access." };
  const need = neededLevel(a, cap);
  if (have < need) return { ok: false, why: `${CAPABILITIES[cap]} needs the ${a.levels[need]!.name} level or higher. You're ${a.levels[have]!.name}.` };
  return { ok: true, level: have, aiPerDay: a.levels[have]!.aiPerDay };
}

/** Ability needed for an action on a member. */
export const MEMBER_CAPABILITY: Record<"warn" | "timeout" | "untimeout" | "kick" | "ban" | "unban" | "quarantine" | "release", Capability> = {
  warn: "warn",
  timeout: "timeout",
  untimeout: "timeout",
  kick: "kick",
  ban: "ban",
  unban: "ban",
  quarantine: "quarantine",
  release: "quarantine",
};

/** Ability needed for a slash command, by "command" or "command subcommand". Missing = open to members. */
export const COMMAND_CAPABILITY: Record<string, Capability> = {
  warn: "warn",
  timeout: "timeout",
  untimeout: "timeout",
  kick: "kick",
  ban: "ban",
  unban: "ban",
  quarantine: "quarantine",
  release: "quarantine",
  steal: "emoji",
  purge: "messages",
  slowmode: "channels",
  lock: "channels",
  unlock: "channels",
  lockdown: "security",
  roles: "roles",
  welcome: "server",
  setup: "server",
  case: "records.read",
  "case reason": "records.write",
  "case erase": "records.write",
  note: "records.read",
  "note add": "records.write",
  "note delete": "records.write",
  automod: "automod",
  rule: "ai.settings",
  ai: "ai.settings",
  "ai test": "ai.ask",
  security: "security",
  verification: "security",
  backup: "backups",
};

export function commandCapability(command: string, sub: string | null): Capability | null {
  return (sub && COMMAND_CAPABILITY[`${command} ${sub}`]) || COMMAND_CAPABILITY[command] || null;
}
