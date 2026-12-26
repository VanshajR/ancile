import { MAX_BAN_MS, MAX_TIMEOUT_MS } from "./duration.ts";
import { has, permissionLabel, type MemberFacts, type PermissionName } from "./permissions.ts";

/** Everything that can be done to a member. New ways to ask (AI included) must go through this same list. */
export type MemberAction =
  | { kind: "warn" }
  | { kind: "timeout"; ms: number }
  | { kind: "untimeout" }
  | { kind: "kick" }
  | { kind: "ban"; ms: number | null; deleteSeconds: number }
  | { kind: "unban" }
  /** All roles off and a long timeout, with the roles kept so they can be given back. */
  | { kind: "quarantine" }
  | { kind: "release" };

export type ChannelAction = "purge" | "slowmode" | "lock" | "unlock";
/** "incident" is a raid or nuke that was stopped, "operator" a request in plain words. */
export type ActionKind = MemberAction["kind"] | ChannelAction | "incident" | "operator" | "delete";

export type Verdict = { ok: true } | { ok: false; why: string };

const no = (why: string): Verdict => ({ ok: false, why });
const OK: Verdict = { ok: true };

const MEMBER_NEEDS: Record<MemberAction["kind"], PermissionName> = {
  warn: "ModerateMembers",
  timeout: "ModerateMembers",
  untimeout: "ModerateMembers",
  kick: "KickMembers",
  ban: "BanMembers",
  unban: "BanMembers",
  quarantine: "ManageRoles",
  release: "ManageRoles",
};

export interface MemberCheck {
  action: MemberAction;
  targetId: string;
  actor: MemberFacts;
  bot: MemberFacts;
  /** Null when the person isn't in the server. */
  target: MemberFacts | null;
}

/** The one place that decides whether an action on a member may run. Pure, so every rule is testable. */
export function checkMemberAction({ action, targetId, actor, bot, target }: MemberCheck): Verdict {
  const need = MEMBER_NEEDS[action.kind];
  if (!has(actor, need)) return no(`You need the ${permissionLabel(need)} permission for that.`);
  if (targetId === actor.id) return no("You can't do that to yourself.");
  if (targetId === bot.id) return no("I can't do that to myself.");
  if (target && target.id !== targetId) throw new Error("target facts belong to someone else");

  if (action.kind === "timeout" && !(action.ms > 0 && action.ms <= MAX_TIMEOUT_MS)) return no("A timeout can last at most 28 days.");
  if (action.kind === "ban") {
    if (action.ms !== null && !(action.ms > 0 && action.ms <= MAX_BAN_MS)) return no("A temporary ban can last at most 5 years.");
    if (!(action.deleteSeconds >= 0 && action.deleteSeconds <= 604_800)) return no("Messages can be deleted for the last 7 days at most.");
  }

  if (target) {
    if (target.isOwner) return no("Nobody can do that to the server owner.");
    if (!actor.isOwner && actor.topRole <= target.topRole) return no("Their highest role is level with or above yours.");
  } else if (action.kind !== "ban" && action.kind !== "unban") {
    return no("That person isn't in this server.");
  }

  // A warning is only a record and a DM, so the bot's own rank doesn't matter.
  if (action.kind === "warn") return OK;
  if (!has(bot, need)) return no(`I need the ${permissionLabel(need)} permission for that.`);
  if ((action.kind === "quarantine" || action.kind === "release") && !has(bot, "ModerateMembers")) return no(`I need the ${permissionLabel("ModerateMembers")} permission for that.`);
  if (target) {
    if (!bot.isOwner && bot.topRole <= target.topRole) return no("Their highest role is level with or above mine. Move my role higher in Server Settings > Roles.");
    if (action.kind === "timeout" && has(target, "Administrator")) return no("Discord doesn't allow timing out someone with Administrator.");
  }
  return OK;
}

const CHANNEL_NEEDS: Record<ChannelAction, { actor: PermissionName; bot: PermissionName[] }> = {
  purge: { actor: "ManageMessages", bot: ["ViewChannel", "ReadMessageHistory", "ManageMessages"] },
  slowmode: { actor: "ManageChannels", bot: ["ViewChannel", "ManageChannels"] },
  lock: { actor: "ManageChannels", bot: ["ViewChannel", "ManageRoles"] },
  unlock: { actor: "ManageChannels", bot: ["ViewChannel", "ManageRoles"] },
};

/** `permissions` here must be the ones that apply in that channel, not server-wide. */
export function checkChannelAction(action: ChannelAction, actor: MemberFacts, bot: MemberFacts): Verdict {
  const need = CHANNEL_NEEDS[action];
  if (!has(actor, need.actor)) return no(`You need the ${permissionLabel(need.actor)} permission in this channel.`);
  const missing = need.bot.filter((p) => !has(bot, p));
  return missing.length ? no(`In this channel I need: ${missing.map(permissionLabel).join(", ")}.`) : OK;
}
