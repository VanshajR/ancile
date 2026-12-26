import { MAX_TIMEOUT_MS, parseDuration, type MemberAction, type PermissionName } from "@ancile/core";
import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { NO_REASON, pastTense, runMemberAction } from "../actions.ts";
import { factsOf, findMember, memberPort, type Command } from "../discord.ts";
import { UserError, type CommandDef, type Context } from "./types.ts";

const DELETE_CHOICES = [
  { name: "Nothing", value: 0 },
  { name: "Last hour", value: 3600 },
  { name: "Last day", value: 86_400 },
  { name: "Last 7 days", value: 604_800 },
];

function base(name: string, description: string, permission: PermissionName) {
  const b = new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits[permission]);
  b.addUserOption((o) => o.setName("user").setDescription("Who (a user ID works too)").setRequired(true));
  return b;
}

const withReason = (b: SlashCommandBuilder, required = false) =>
  b.addStringOption((o) => o.setName("reason").setDescription("Why. Members see this if DMs are on.").setMaxLength(400).setRequired(required));

function lengthOf(text: string): number {
  const ms = parseDuration(text);
  if (ms === null) throw new UserError("I couldn't read that length. Use something like 30m, 12h or 7d.");
  return ms;
}

async function act(i: Command, ctx: Context, action: MemberAction): Promise<void> {
  const user = i.options.getUser("user", true);
  const [target, actor, bot] = await Promise.all([findMember(i.guild, user.id), findMember(i.guild, i.user.id), i.guild.members.fetchMe({ force: true })]);
  if (!actor) throw new UserError("You're not in this server.");
  const out = await runMemberAction(ctx.store, memberPort(i.guild, ctx.store), {
    guildId: i.guildId,
    guildName: i.guild.name,
    staffName: i.user.username,
    reason: i.options.getString("reason")?.trim() || NO_REASON,
    action,
    targetId: user.id,
    actor: factsOf(actor),
    bot: factsOf(bot),
    target: target && factsOf(target),
  });
  if (!out.ok) throw new UserError(out.why);
  const length = out.case.detail ? ` (${out.case.detail.toLowerCase()})` : "";
  await i.editReply([`<@${user.id}> was ${pastTense(action.kind)}${length}. Case #${out.case.number}.`, ...out.notes].join("\n"));
}

export const memberCommands: CommandDef[] = [
  {
    data: withReason(base("warn", "Warn a member and keep it on record", "ModerateMembers"), true),
    run: (i, ctx) => act(i, ctx, { kind: "warn" }),
  },
  {
    data: withReason(
      base("timeout", "Stop a member from talking for a while", "ModerateMembers")
        .addStringOption((o) => o.setName("length").setDescription("For example 30m, 12h or 7d. At most 28d.").setRequired(true)) as SlashCommandBuilder,
    ),
    run: (i, ctx) => {
      const ms = lengthOf(i.options.getString("length", true));
      if (ms > MAX_TIMEOUT_MS) throw new UserError("A timeout can last at most 28 days.");
      return act(i, ctx, { kind: "timeout", ms });
    },
  },
  {
    data: withReason(base("untimeout", "End a member's timeout early", "ModerateMembers")),
    run: (i, ctx) => act(i, ctx, { kind: "untimeout" }),
  },
  {
    data: withReason(base("kick", "Remove a member. They can join again.", "KickMembers")),
    run: (i, ctx) => act(i, ctx, { kind: "kick" }),
  },
  {
    data: withReason(
      base("ban", "Ban someone, for good or for a while", "BanMembers")
        .addStringOption((o) => o.setName("length").setDescription("For example 7d. Leave empty for a permanent ban."))
        .addIntegerOption((o) => o.setName("delete").setDescription("Which of their messages to delete. Default: nothing.").addChoices(...DELETE_CHOICES)) as SlashCommandBuilder,
    ),
    run: (i, ctx) => {
      const length = i.options.getString("length");
      return act(i, ctx, { kind: "ban", ms: length ? lengthOf(length) : null, deleteSeconds: i.options.getInteger("delete") ?? 0 });
    },
  },
  {
    data: withReason(base("unban", "Lift a ban", "BanMembers")),
    run: (i, ctx) => act(i, ctx, { kind: "unban" }),
  },
];
