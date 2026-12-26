import { checkChannelAction, formatDuration, type ChannelAction } from "@ancile/core";
import type { Case } from "@ancile/db";
import {
  InteractionContextType, PermissionFlagsBits, SlashCommandBuilder,
  type GuildTextBasedChannel, type Message, type PermissionOverwriteOptions,
} from "discord.js";
import { auditReason, NO_REASON } from "../actions.ts";
import { factsOf, postCase, refused, type Command } from "../discord.ts";
import { UserError, type CommandDef, type Context } from "./types.ts";

const DAY_MS = 86_400_000;
/** Discord refuses to bulk delete messages older than 14 days. One hour of margin. */
const BULK_LIMIT_MS = 14 * DAY_MS - 3_600_000;
const SCAN_LIMIT = 1000;
const LOCKED = ["SendMessages", "SendMessagesInThreads"] as const;

const base = (name: string, description: string, permission: bigint) =>
  new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(permission);

function allowed(i: Command, action: ChannelAction): GuildTextBasedChannel {
  const me = i.guild.members.me;
  if (!i.channel || !me) throw new UserError("I can't see this channel.");
  // The permissions Discord sends with the command are the ones that apply in this channel.
  const v = checkChannelAction(action, factsOf(i.member, i.memberPermissions), factsOf(me, i.appPermissions));
  if (!v.ok) throw new UserError(v.why);
  return i.channel;
}

/** Records the case, runs the work, then closes and logs it. `work` returns the final details. */
async function record(i: Command, ctx: Context, kind: ChannelAction, targetId: string | null, work: (why: string) => Promise<string>): Promise<{ c: Case; note: string }> {
  const reason = i.options.getString("reason")?.trim() || NO_REASON;
  const c = ctx.store.openCase({ guildId: i.guildId, kind, targetId, channelId: i.channelId, staffId: i.user.id, reason, detail: "" });
  try {
    ctx.store.finishCase(i.guildId, c.number, await work(auditReason(c.number, i.user.username, reason)));
  } catch (e) {
    if (refused(e)) ctx.store.failCase(i.guildId, c.number);
    throw e;
  }
  const done = ctx.store.case(i.guildId, c.number)!;
  return { c: done, note: (await postCase(i.guild, ctx.store, done)) ? "" : "\nI couldn't post in the log channel. Check it with /setup." };
}

/** Newest first, skipping pinned messages and anything too old to bulk delete. */
async function collect(channel: GuildTextBasedChannel, want: number, userId: string | null): Promise<Message[]> {
  const found: Message[] = [];
  const oldest = Date.now() - BULK_LIMIT_MS;
  let before: string | undefined;
  for (let seen = 0; seen < SCAN_LIMIT && found.length < want; seen += 100) {
    const page = await channel.messages.fetch({ limit: 100, cache: false, ...(before && { before }) });
    for (const m of page.values()) {
      if (m.createdTimestamp < oldest) return found;
      if (!m.pinned && (!userId || m.author.id === userId) && found.length < want) found.push(m);
    }
    before = page.lastKey();
    if (page.size < 100) break;
  }
  return found;
}

function lockable(channel: GuildTextBasedChannel) {
  if (channel.isThread() || !("permissionOverwrites" in channel)) throw new UserError("Threads can't be locked with this. Use it in the channel itself.");
  return channel;
}

export const channelCommands: CommandDef[] = [
  {
    data: base("purge", "Delete recent messages in this channel", PermissionFlagsBits.ManageMessages)
      .addIntegerOption((o) => o.setName("amount").setDescription("How many").setMinValue(1).setMaxValue(100).setRequired(true))
      .addUserOption((o) => o.setName("user").setDescription("Only messages from this person"))
      .addStringOption((o) => o.setName("reason").setDescription("Why").setMaxLength(400)),
    async run(i, ctx) {
      const channel = allowed(i, "purge");
      const user = i.options.getUser("user");
      const messages = await collect(channel, i.options.getInteger("amount", true), user?.id ?? null);
      if (!messages.length) throw new UserError("Nothing to delete. Pinned messages and messages older than 14 days are skipped.");
      let deleted = 0;
      const { c, note } = await record(i, ctx, "purge", user?.id ?? null, async () => {
        deleted = (await channel.bulkDelete(messages, true)).size;
        return `${deleted} message${deleted === 1 ? "" : "s"}`;
      });
      await i.editReply(`Deleted ${c.detail}. Case #${c.number}.${note}`);
    },
  },
  {
    data: base("slowmode", "Set how long members wait between messages here", PermissionFlagsBits.ManageChannels)
      .addIntegerOption((o) => o.setName("seconds").setDescription("0 turns it off").setMinValue(0).setMaxValue(21_600).setRequired(true))
      .addStringOption((o) => o.setName("reason").setDescription("Why").setMaxLength(400)),
    async run(i, ctx) {
      const channel = allowed(i, "slowmode");
      const seconds = i.options.getInteger("seconds", true);
      const { c, note } = await record(i, ctx, "slowmode", null, async (why) => {
        await channel.setRateLimitPerUser(seconds, why);
        return seconds ? formatDuration(seconds * 1000) : "Off";
      });
      await i.editReply(`Slow mode: ${c.detail.toLowerCase()}. Case #${c.number}.${note}`);
    },
  },
  {
    data: base("lock", "Stop members from posting in this channel", PermissionFlagsBits.ManageChannels)
      .addStringOption((o) => o.setName("reason").setDescription("Why").setMaxLength(400)),
    async run(i, ctx) {
      const channel = lockable(allowed(i, "lock"));
      const now = channel.permissionOverwrites.cache.get(i.guildId);
      const previous = Object.fromEntries(LOCKED.map((p) => [p, now?.allow.has(p) ? true : now?.deny.has(p) ? false : null]));
      if (!ctx.store.saveLock(i.guildId, channel.id, previous)) throw new UserError("This channel is already locked. Use /unlock to open it.");
      const { c, note } = await record(i, ctx, "lock", null, async (reason) => {
        await channel.permissionOverwrites.edit(i.guildId, { SendMessages: false, SendMessagesInThreads: false }, { reason });
        return "";
      }).catch((e) => {
        if (refused(e)) ctx.store.dropLock(channel.id);
        throw e;
      });
      await i.editReply(`Locked. Roles that are allowed to post here by name still can. Case #${c.number}.${note}`);
    },
  },
  {
    data: base("unlock", "Open a channel that was locked with /lock", PermissionFlagsBits.ManageChannels)
      .addStringOption((o) => o.setName("reason").setDescription("Why").setMaxLength(400)),
    async run(i, ctx) {
      const channel = lockable(allowed(i, "unlock"));
      const previous = ctx.store.lock(channel.id) as PermissionOverwriteOptions | null;
      if (!previous) throw new UserError("I didn't lock this channel, so I don't know what to put back.");
      const { c, note } = await record(i, ctx, "unlock", null, async (reason) => {
        await channel.permissionOverwrites.edit(i.guildId, previous, { reason });
        return "";
      });
      ctx.store.dropLock(channel.id);
      await i.editReply(`Unlocked. Case #${c.number}.${note}`);
    },
  },
];
