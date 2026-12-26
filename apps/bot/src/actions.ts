import { checkMemberAction, formatDuration, type MemberAction, type MemberCheck } from "@ancile/core";
import type { Case, Store } from "@ancile/db";

/** The Discord calls an action needs. An interface so the order of steps can be tested without Discord. */
export interface MemberPort {
  /** Null when the DM couldn't be delivered. `retract` takes it back. */
  dm(userId: string, text: string, caseNumber: number): Promise<{ retract(): Promise<void> } | null>;
  timeout(userId: string, ms: number | null, reason: string): Promise<void>;
  kick(userId: string, reason: string): Promise<void>;
  ban(userId: string, deleteSeconds: number, reason: string): Promise<void>;
  unban(userId: string, reason: string): Promise<void>;
  quarantine(userId: string, reason: string): Promise<void>;
  release(userId: string, reason: string): Promise<void>;
  /** True when Discord clearly said no. False when the answer got lost, so the action may have happened. */
  refused(e: unknown): boolean;
  /** False when a log channel is set but the post failed. */
  log(c: Case): Promise<boolean>;
}

export interface MemberRequest extends MemberCheck {
  guildId: string;
  guildName: string;
  staffName: string;
  reason: string;
  /** No DM: for bots, and for clearing a raid where hundreds of DMs would get the bot flagged. */
  quiet?: boolean;
}

export type Outcome = { ok: true; case: Case; notes: string[] } | { ok: false; why: string };

export const NO_REASON = "No reason given";

/** Our bans are recognised by this when a timer runs out. */
export const auditPrefix = (caseNumber: number) => `Ancile case #${caseNumber} `;

/** Discord cuts off at 512. */
export const auditReason = (caseNumber: number, staffName: string, reason: string) => `${auditPrefix(caseNumber)}by ${staffName}: ${reason}`.slice(0, 512);

const PAST: Record<MemberAction["kind"], string> = {
  warn: "warned", timeout: "timed out", untimeout: "released from timeout", kick: "kicked", ban: "banned", unban: "unbanned",
  quarantine: "put in quarantine", release: "released from quarantine",
};
export const pastTense = (kind: MemberAction["kind"]) => PAST[kind];

function detailOf(a: MemberAction): string {
  if (a.kind === "timeout") return formatDuration(a.ms);
  if (a.kind === "ban") return a.ms === null ? "Permanent" : formatDuration(a.ms);
  return "";
}

/** Check, record, tell the member, act, log. Every way of acting on a member goes through here. */
export async function runMemberAction(store: Store, port: MemberPort, r: MemberRequest, now: () => number = Date.now): Promise<Outcome> {
  const verdict = checkMemberAction(r);
  if (!verdict.ok) return verdict;

  const { action, targetId } = r;
  const settings = store.settings(r.guildId);
  const notes: string[] = [];
  const c = store.openCase({
    guildId: r.guildId, kind: action.kind, targetId, channelId: null, staffId: r.actor.id, reason: r.reason, detail: detailOf(action),
  });

  // Before the action: someone who has been kicked or banned can't be reached any more.
  let dm: Awaited<ReturnType<MemberPort["dm"]>> = null;
  if (settings.dmMembers && r.target && !r.quiet && action.kind !== "untimeout") {
    const length = action.kind === "timeout" || (action.kind === "ban" && action.ms !== null) ? ` for ${c.detail}` : "";
    dm = await port.dm(targetId, `You were ${PAST[action.kind]} in **${r.guildName}**${length}.\nReason: ${r.reason}`, c.number).catch(() => null);
    if (!dm) notes.push("I couldn't DM them.");
  }

  const why = auditReason(c.number, r.staffName, r.reason);
  try {
    switch (action.kind) {
      case "warn": break;
      case "timeout": await port.timeout(targetId, action.ms, why); break;
      case "untimeout": await port.timeout(targetId, null, why); break;
      case "kick": await port.kick(targetId, why); break;
      case "ban": await port.ban(targetId, action.deleteSeconds, why); break;
      case "unban": await port.unban(targetId, why); break;
      case "quarantine": await port.quarantine(targetId, why); break;
      case "release": await port.release(targetId, why); break;
    }
  } catch (e) {
    if (port.refused(e)) {
      store.failCase(r.guildId, c.number);
      await dm?.retract().catch(() => undefined);
    } else if (action.kind === "ban" && action.ms !== null) {
      // The ban may be real, so it must still end. The timer checks that the ban is ours before lifting it.
      store.setTempBan(r.guildId, targetId, c.number, now() + action.ms);
    }
    throw e;
  }

  if (action.kind === "ban") store.finishBan(c, action.ms === null ? null : now() + action.ms);
  else if (action.kind === "unban") store.finishBan(c, null);
  else store.finishCase(r.guildId, c.number);

  const done = store.case(r.guildId, c.number)!;
  if (!(await port.log(done).catch(() => false))) notes.push("I couldn't post in the log channel. Check it with /setup.");
  return { ok: true, case: done, notes };
}
