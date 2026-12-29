import { MEMBER_CAPABILITY, type MemberAction } from "@ancile/core";
import { check } from "./access.ts";
import type { Guild, GuildMember } from "discord.js";
import { runMemberAction, type Outcome } from "./actions.ts";
import { UserError, type Bot } from "./context.ts";
import { factsOf, findMember, memberPort, type Evidence } from "./discord.ts";
import { noteAct } from "./security.ts";

export interface Order {
  /** The staff member who asked, or "bot" for automatic action. Their rights are what counts, never the bot's alone. */
  by: GuildMember | "bot";
  targetId: string;
  action: MemberAction;
  reason: string;
  quiet?: boolean;
  /** The message it is about, for staff. */
  evidence?: Evidence;
}

/** The single door for acting on a member: commands, buttons, automod and the AI operator all come through here. */
export async function moderate(bot: Bot, guild: Guild, o: Order): Promise<Outcome> {
  const [me, target, staff] = await Promise.all([
    guild.members.fetchMe({ force: true }),
    findMember(guild, o.targetId),
    o.by === "bot" ? null : findMember(guild, o.by.id),
  ]);
  const actor = o.by === "bot" ? me : staff;
  if (!actor) throw new UserError("You're not in this server.");
  if (o.by !== "bot") {
    const v = check(bot, actor, MEMBER_CAPABILITY[o.action.kind]);
    if (!v.ok) return { ok: false, why: v.why };
  }

  if (o.action.kind === "release") {
    const roles = bot.store.quarantine(guild.id, o.targetId);
    if (!roles) return { ok: false, why: "That person isn't in quarantine." };
    // Without this, a low mod could hand a hacked admin their rights back.
    const top = Math.max(0, ...roles.map((r) => guild.roles.cache.get(r)?.position ?? 0));
    if (guild.ownerId !== actor.id && actor.roles.highest.position <= top) return { ok: false, why: "They held a role level with or above yours, so someone higher has to release them." };
  }

  const out = await runMemberAction(bot.store, memberPort(guild, bot.store, o.evidence), {
    guildId: guild.id,
    guildName: guild.name,
    staffName: o.by === "bot" ? "Ancile" : actor.user.username,
    reason: o.reason,
    action: o.action,
    targetId: o.targetId,
    actor: factsOf(actor),
    bot: factsOf(me),
    target: target && factsOf(target),
    quiet: o.quiet || (target?.user.bot ?? false),
  });
  // Counted against the person who asked: a hacked mod can't use the bot to get round anti-nuke.
  if (out.ok && o.by !== "bot" && (o.action.kind === "ban" || o.action.kind === "kick")) noteAct(bot, guild, actor.id, o.action.kind, o.targetId);
  return out;
}
