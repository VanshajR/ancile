import type { AiVerdict } from "@ancile/core";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, messageLink, type Guild, type GuildMember, type Message } from "discord.js";
import { alertStaff, AMBER, BLUE, RED } from "./alerts.ts";
import { UserError, type Bot } from "./context.ts";
import { postCase } from "./discord.ts";
import { moderate } from "./moderate.ts";

/** Kept with a removal so staff can judge an appeal. */
export interface Evidence {
  text: string;
  files: string[];
  channelId: string;
  rule: string;
}
const EVIDENCE_DAYS = 30;

export interface ReviewData {
  channelId: string;
  messageId: string;
  authorId: string;
  text: string;
  files: string[];
  why: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
/** Behind a spoiler, and with every formatting character made harmless. */
const shown = (text: string) => (text ? `||${escapeMarkdown(clip(text, 800)).replaceAll("||", "| |")}||` : "(no text)");

export const isStaff = (m: GuildMember | null | undefined): boolean => Boolean(m && (m.id === m.guild.ownerId || m.permissions.any(["ManageMessages", "ModerateMembers", "ManageGuild", "KickMembers", "BanMembers"])));

export const evidenceOf = (m: Message<true>, rule: string): Evidence => ({ text: clip(m.content, 2000), files: m.attachments.map((a) => a.name), channelId: m.channelId, rule });

/** Takes one message down, records it, tells the author. Returns false when it was already gone. */
export async function removeMessage(bot: Bot, m: Message<true>, why: string, o: { by?: GuildMember; keepEvidence?: boolean; tell?: boolean } = {}): Promise<boolean> {
  try {
    await m.delete();
  } catch {
    return false;
  }
  const c = bot.store.openCase({ guildId: m.guildId, kind: "delete", targetId: m.author.id, channelId: m.channelId, staffId: o.by?.id ?? bot.client.user.id, reason: clip(why, 400), detail: "" });
  bot.store.finishCase(m.guildId, c.number);
  if (o.keepEvidence !== false) bot.store.saveEvidence(m.guildId, c.number, evidenceOf(m, why), EVIDENCE_DAYS);
  if (o.tell !== false && bot.store.settings(m.guildId).dmMembers) {
    const appeal = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`appeal:${m.guildId}:${c.number}`).setLabel("Appeal").setStyle(ButtonStyle.Secondary));
    await bot.client.users.send(m.author.id, { content: `Your message in **${m.guild.name}** (#${"name" in m.channel ? m.channel.name : "channel"}) was removed.\nReason: ${clip(why, 400)}`, components: [appeal] }).catch(() => undefined);
  }
  await postCase(m.guild, bot.store, bot.store.case(m.guildId, c.number)!);
  return true;
}

export const reviewButtons = (id: number) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`card:${id}:remove`).setLabel("Remove message").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`card:${id}:timeout`).setLabel("Remove + timeout 1 day").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`card:${id}:ban`).setLabel("Remove + ban").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`card:${id}:ok`).setLabel("It's fine").setStyle(ButtonStyle.Secondary),
  );

export interface ReviewOptions {
  title: string;
  verdict: AiVerdict | null;
  facts: string[];
  report?: { reason: string; count: string };
  /** Nothing seems wrong: listed so staff can disagree, but not shouting. */
  calm?: boolean;
  image?: string;
  /** Don't copy the message into the card. */
  hide?: boolean;
}

/** Asks staff to decide. False when this message already has a card. */
export async function askStaff(bot: Bot, m: Message<true>, o: ReviewOptions): Promise<boolean> {
  const why = o.verdict?.why || o.facts[0] || o.report?.reason || "Needs a look";
  const data: ReviewData = { channelId: m.channelId, messageId: m.id, authorId: m.author.id, text: o.hide ? "" : clip(m.content, 1500), files: m.attachments.map((a) => a.name), why };
  const id = bot.store.addCard(m.guildId, "review", m.id, data);
  if (id === null) return false;
  const high = o.verdict?.breaks === "yes" && o.verdict.severity === "high";
  const e = new EmbedBuilder()
    .setTitle(o.title)
    .setURL(messageLink(m.channelId, m.id, m.guildId))
    .setColor(o.calm ? BLUE : high ? RED : AMBER)
    .setTimestamp(m.createdTimestamp)
    .addFields({ name: "By", value: `<@${m.author.id}>`, inline: true }, { name: "In", value: `<#${m.channelId}>`, inline: true }, { name: "Message", value: o.hide ? "Not copied here on purpose." : shown(m.content) });
  if (m.attachments.size) e.addFields({ name: "Files", value: clip(m.attachments.map((a) => escapeMarkdown(a.name)).join(", "), 500) });
  if (o.report) e.addFields({ name: `Reported (${o.report.count})`, value: escapeMarkdown(clip(o.report.reason || "No reason given", 500)) });
  if (o.verdict) e.addFields({ name: `AI: ${{ yes: "breaks the rules", no: "looks fine", unsure: "not sure" }[o.verdict.breaks]} (${o.verdict.category.replace("_", " ")}, ${o.verdict.severity})`, value: escapeMarkdown(clip(o.verdict.why || "-", 500)) });
  if (o.facts.length) e.addFields({ name: "Checks", value: escapeMarkdown(clip(o.facts.join("\n"), 900)) });
  const posted = await alertStaff(bot, m.guild, { embeds: [e], components: [reviewButtons(id)] });
  return Boolean(posted);
}

/** Someone pressed a button on a review card. Returns what to write on it. */
export async function settleReview(bot: Bot, guild: Guild, staff: GuildMember, id: number, choice: string): Promise<string> {
  const card = bot.store.card<ReviewData>(guild.id, id);
  if (!card || card.kind !== "review") throw new UserError("This card is too old.");
  const d = card.data;
  const channel = await guild.channels.fetch(d.channelId).catch(() => null);
  const rights = channel ? channel.permissionsFor(staff) : staff.permissions;
  if (!rights.has("ManageMessages")) throw new UserError("You need the Manage Messages permission in that channel.");
  if (choice === "timeout" && !staff.permissions.has("ModerateMembers")) throw new UserError("You need the Timeout Members permission for that.");
  if (choice === "ban" && !staff.permissions.has("BanMembers")) throw new UserError("You need the Ban Members permission for that.");
  if (staff.id === d.authorId) throw new UserError("Someone else has to decide about your own message.");
  if (!bot.store.closeCard(guild.id, id, choice, staff.id)) throw new UserError(`<@${card.closedBy}> already decided this.`);
  try {
    if (choice === "ok") {
      if (d.text) bot.store.addExample(guild.id, d.text, "is fine");
      bot.store.setReportOutcome(guild.id, d.messageId, "dismissed");
      return `<@${staff.id}> decided: it's fine.`;
    }
    if (choice !== "remove") {
      const out = await moderate(bot, guild, { by: staff, targetId: d.authorId, action: choice === "ban" ? { kind: "ban", ms: null, deleteSeconds: 0 } : { kind: "timeout", ms: 86_400_000 }, reason: d.why });
      if (!out.ok) throw new UserError(out.why);
    }
    const m = channel?.isTextBased() ? await channel.messages.fetch(d.messageId).catch(() => null) : null;
    const gone = m ? !(await removeMessage(bot, m as Message<true>, d.why, { by: staff, tell: choice === "remove", keepEvidence: Boolean(d.text) })) : true;
    if (d.text) bot.store.addExample(guild.id, d.text, "breaks the rules");
    bot.store.setReportOutcome(guild.id, d.messageId, "upheld");
    return `<@${staff.id}> decided: ${{ remove: "removed", timeout: "removed, timeout for a day", ban: "removed, banned" }[choice] ?? choice}.${gone ? " The message was already gone." : ""}`;
  } catch (e) {
    bot.store.reopenCard(guild.id, id);
    throw e;
  }
}
