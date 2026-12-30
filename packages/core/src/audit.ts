import { has, permissionLabel, type MemberFacts, type PermissionName } from "./permissions.ts";

export interface RoleFacts {
  id: string;
  name: string;
  position: number;
  permissions: bigint;
  isEveryone: boolean;
  /** Set when the role belongs to a bot. */
  botId: string | null;
}

export interface ServerFacts {
  bot: MemberFacts;
  roles: RoleFacts[];
  /** 0 = none, 4 = highest. */
  verificationLevel: number;
  staffNeed2fa: boolean;
}

export interface Finding {
  level: "problem" | "warning";
  text: string;
}

/** What the features that exist today need. */
export const BOT_NEEDS: PermissionName[] = [
  "ViewChannel", "SendMessages", "EmbedLinks", "ReadMessageHistory", "ManageMessages",
  "ManageChannels", "ManageRoles", "ModerateMembers", "KickMembers", "BanMembers",
  "ManageGuild", "ManageWebhooks", "ManageGuildExpressions", "CreateGuildExpressions", "ViewAuditLog", "AddReactions", "AttachFiles",
  "Connect", "MoveMembers", "MuteMembers", "DeafenMembers", "ManageNicknames", "PinMessages", "ManageThreads", "CreatePublicThreads", "CreatePrivateThreads", "SendMessagesInThreads",
  "CreateInstantInvite", "ManageEvents", "CreateEvents", "SendPolls",
];

const DANGEROUS: PermissionName[] = [
  "Administrator", "ManageGuild", "ManageRoles", "ManageChannels", "ManageWebhooks",
  "BanMembers", "KickMembers", "ModerateMembers", "ManageMessages", "MentionEveryone",
];

const names = (roles: RoleFacts[]) => roles.slice(0, 8).map((r) => r.name).join(", ") + (roles.length > 8 ? ` and ${roles.length - 8} more` : "");

/** Weak spots in how a server is set up. */
export function auditServer({ bot, roles, verificationLevel, staffNeed2fa }: ServerFacts): Finding[] {
  const out: Finding[] = [];
  const add = (level: Finding["level"], text: string) => out.push({ level, text });
  const holds = (r: RoleFacts, p: PermissionName) => has({ isOwner: false, permissions: r.permissions }, p);

  const missing = BOT_NEEDS.filter((p) => !has(bot, p));
  if (missing.length) add("problem", `I'm missing: ${missing.map(permissionLabel).join(", ")}.`);

  const everyone = roles.find((r) => r.isEveryone);
  if (everyone) {
    const loose = DANGEROUS.filter((p) => holds(everyone, p));
    if (holds(everyone, "Administrator")) add("problem", "@everyone has Administrator: any member can destroy this server.");
    else if (loose.length) add("problem", `@everyone has: ${loose.map(permissionLabel).join(", ")}.`);
  }

  const others = roles.filter((r) => !r.isEveryone && r.botId !== bot.id);
  const above = others.filter((r) => r.position >= bot.topRole);
  if (above.length) add("warning", `I can't act on anyone holding these roles, because they are level with or above mine: ${names(above)}.`);

  const admins = others.filter((r) => holds(r, "Administrator"));
  const adminBots = admins.filter((r) => r.botId);
  const adminPeople = admins.filter((r) => !r.botId);
  if (adminBots.length) add("warning", `Bots with Administrator: ${names(adminBots)}. If one is hacked, so is the server. Give them only what they use.`);
  if (adminPeople.length > 2) add("warning", `${adminPeople.length} roles have Administrator: ${names(adminPeople)}. Fewer is safer.`);

  if (!staffNeed2fa) add("warning", "Staff don't need two-factor login. Turn it on in Server Settings > Safety Setup.");
  if (verificationLevel < 2) add("warning", "The verification level is low, so brand new accounts can post at once.");
  return out;
}
