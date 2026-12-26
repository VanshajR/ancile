import { PermissionFlagsBits } from "discord-api-types/v10";

export type PermissionName = keyof typeof PermissionFlagsBits;

/** What the checks need to know about one member. Built fresh from Discord for every action, never from the asker's words. */
export interface MemberFacts {
  id: string;
  isOwner: boolean;
  /** Position of the highest role. Higher outranks lower. */
  topRole: number;
  permissions: bigint;
}

export function has(who: Pick<MemberFacts, "isOwner" | "permissions">, name: PermissionName): boolean {
  if (who.isOwner || (who.permissions & PermissionFlagsBits.Administrator) !== 0n) return true;
  return (who.permissions & PermissionFlagsBits[name]) !== 0n;
}

/** "ModerateMembers" is shown as "Timeout Members" in Discord's own settings, so messages use that name. */
const SHOWN_AS: Partial<Record<PermissionName, string>> = {
  ModerateMembers: "Timeout Members",
  ManageGuild: "Manage Server",
  ManageRoles: "Manage Roles / Permissions",
};

export const permissionLabel = (name: PermissionName): string => SHOWN_AS[name] ?? name.replace(/([a-z])([A-Z])/g, "$1 $2");
