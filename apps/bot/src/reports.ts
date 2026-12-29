import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, LabelBuilder, messageLink, ModalBuilder, TextInputBuilder, TextInputStyle, type Guild, type GuildMember, type Message } from "discord.js";
import { alertStaff, AMBER, BLUE } from "./alerts.ts";
import { askStaff, isStaff } from "./cards.ts";
import { UserError, type Bot } from "./context.ts";
import { caseTitle, type Evidence } from "./discord.ts";
import { askJudge, deepLook, quickLook } from "./look.ts";
import { applyVerdict } from "./messages.ts";
import { moderate } from "./moderate.ts";

const PER_HOUR = 5;

const form = (id: string, title: string, label: string, hint: string, required: boolean) =>
  new ModalBuilder().setCustomId(id).setTitle(title).addLabelComponents(
    new LabelBuilder().setLabel(label).setTextInputComponent(new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Paragraph).setPlaceholder(hint).setMaxLength(500).setRequired(required)),
  );

export const reportForm = (m: { channelId: string; id: string }) => form(`report:${m.channelId}:${m.id}`, "Report message", "What's wrong with it?", "Optional. The person you report never sees who you are.", false);
export const appealForm = (guildId: string, number: number) => form(`appeal-send:${guildId}:${number}`, "Appeal", "Why should this be changed?", "Staff will read this.", true);

/** Handles one report. Returns what to tell the reporter. */
export async function fileReport(bot: Bot, m: Message<true>, reporter: GuildMember, reason: string): Promise<string> {
  const { guild } = m;
  if (m.author.id === reporter.id) throw new UserError("That's your own message. You can delete it yourself.");
  if (m.author.id === bot.client.user.id) throw new UserError("That's one of mine. Tell the staff if something is wrong with it.");
  const record = bot.store.reporterRecord(guild.id, reporter.id);
  if (record.lastHour >= PER_HOUR) throw new UserError("You've sent a lot of reports in the last hour. Please wait a bit, or write to the staff.");
  if (!bot.store.addReport({ guildId: guild.id, messageId: m.id, reporterId: reporter.id, authorId: m.author.id, reason })) return "You already reported this one. Staff can see it.";

  const author = m.member ?? (await guild.members.fetch(m.author.id).catch(() => null));
  if (author && isStaff(author) && !author.user.bot) {
    // Never decided by AI, and never shown where the person themselves could read it.
    const e = new EmbedBuilder().setTitle("Report about a staff member").setURL(messageLink(m.channelId, m.id, guild.id)).setColor(AMBER)
      .setDescription(`Only you get this one.\n**By:** <@${author.id}> in <#${m.channelId}>\n**Message:** ${escapeMarkdown(m.content.slice(0, 1000)) || "(no text)"}\n**Reported by:** <@${reporter.id}>\n**Reason:** ${escapeMarkdown(reason) || "none given"}`)
      .setFooter({ text: guild.name });
    if (author.id === guild.ownerId) throw new UserError("That's the server owner, so there is nobody above them here. For serious things, use Discord's own report.");
    const sent = await bot.client.users.send(guild.ownerId, { embeds: [e] }).catch(() => null);
    if (!sent) throw new UserError("That's a staff member, and I couldn't reach the server owner. Please write to the owner yourself.");
    return "Thanks. Because it's about a staff member, it went to the server owner only.";
  }

  const count = `by <@${reporter.id}>, ${record.upheld} upheld and ${record.dismissed} dismissed before`;
  const report = { reason, count: `${record.upheld} upheld, ${record.dismissed} dismissed before` };
  // Someone whose reports are mostly wrong doesn't get to spend the AI budget or trigger anything by themselves.
  const trusted = !(record.dismissed >= 5 && record.upheld * 4 < record.dismissed);
  const quick = quickLook(bot, m);
  const deep = trusted ? await deepLook(bot, m, true) : { hit: null, facts: [], odd: false, images: [] };
  const facts = [...(quick.hit ? [quick.hit.why] : []), ...(deep.hit ? [deep.hit.why] : []), ...deep.facts, `Reported ${count}`];
  const verdict = trusted ? await askJudge(bot, m, { facts: facts.slice(0, -1), images: deep.images }, reason) : null;
  if (verdict && verdict.breaks !== "no") {
    const removed = await applyVerdict(bot, m, verdict, facts, "Reported message", report);
    if (removed) {
      bot.store.setReportOutcome(guild.id, m.id, "upheld");
      return "Thanks. The message broke the rules and has been removed.";
    }
    return "Thanks. Staff have been asked to look at it.";
  }
  const fresh = await askStaff(bot, m, { title: verdict ? "Reported, but it looks fine" : "Reported message", verdict, facts, report, calm: verdict !== null });
  if (!fresh) return "Thanks. Staff were already told about this message, and your report was added.";
  return verdict ? "Thanks. At first sight it doesn't break the rules, but staff can see your report and may decide otherwise." : "Thanks. Staff have been asked to look at it.";
}

interface AppealData {
  number: number;
  userId: string;
}

const CAN_UNDO = new Set(["timeout", "ban", "quarantine"]);

export async function fileAppeal(bot: Bot, guildId: string, number: number, userId: string, text: string): Promise<string> {
  const guild = bot.client.guilds.cache.get(guildId);
  const c = guild && bot.store.case(guildId, number);
  if (!guild || !c || c.targetId !== userId) throw new UserError("I can't find that case.");
  const id = bot.store.addCard(guildId, "appeal", String(number), { number, userId } satisfies AppealData);
  if (id === null) return "You already appealed this. One appeal per case.";
  const ev = bot.store.evidence<Evidence>(guildId, number);
  const e = new EmbedBuilder().setTitle(`Appeal: ${caseTitle(c)}, case #${number}`).setColor(BLUE).setTimestamp().addFields(
    { name: "From", value: `<@${userId}>`, inline: true },
    { name: "Done by", value: `<@${c.staffId}>`, inline: true },
    { name: "Reason then", value: escapeMarkdown(c.reason).slice(0, 1000) },
    { name: "What they say", value: escapeMarkdown(text).slice(0, 1000) },
  );
  if (ev) e.addFields({ name: "The message", value: `||${escapeMarkdown(ev.text.slice(0, 700)).replaceAll("||", "| |") || "(no text)"}||${ev.files.length ? `\nFiles: ${escapeMarkdown(ev.files.join(", ").slice(0, 200))}` : ""}` });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`appeal-yes:${id}`).setLabel(CAN_UNDO.has(c.kind) ? "Accept and undo" : "Accept").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`appeal-no:${id}`).setLabel("Turn down").setStyle(ButtonStyle.Danger),
  );
  await alertStaff(bot, guild, { embeds: [e], components: [row] });
  return "Your appeal was sent to the staff. You'll hear back here.";
}

export async function settleAppeal(bot: Bot, guild: Guild, staff: GuildMember, id: number, yes: boolean): Promise<string> {
  if (!staff.permissions.has("ModerateMembers")) throw new UserError("You need the Timeout Members permission for that.");
  const card = bot.store.card<AppealData>(guild.id, id);
  const c = card?.kind === "appeal" ? bot.store.case(guild.id, card.data.number) : null;
  if (!card || !c) throw new UserError("This appeal is too old.");
  // The owner may be the only staff there is.
  if (c.staffId === staff.id && guild.ownerId !== staff.id) throw new UserError("Someone else has to look at an appeal against your own decision.");
  if (card.data.userId === staff.id) throw new UserError("You can't decide your own appeal.");
  if (!bot.store.closeCard(guild.id, id, yes ? "accepted" : "denied", staff.id)) throw new UserError(`<@${card.closedBy}> already decided this.`);
  let note = "";
  if (yes) {
    const undo = { timeout: "untimeout", ban: "unban", quarantine: "release" }[c.kind as string] as "untimeout" | "unban" | "release" | undefined;
    if (undo) {
      try {
        const out = await moderate(bot, guild, { by: staff, targetId: card.data.userId, action: { kind: undo }, reason: `Appeal against case #${c.number} accepted`, quiet: true });
        if (!out.ok) throw new UserError(out.why);
      } catch (e) {
        bot.store.reopenCard(guild.id, id);
        throw e;
      }
    }
    const ev = bot.store.evidence<Evidence>(guild.id, c.number);
    if (ev?.text) bot.store.addExample(guild.id, ev.text, "is fine");
    if (c.kind === "kick" || c.kind === "delete") note = " They have been told.";
  }
  await bot.client.users.send(card.data.userId, `Your appeal in **${guild.name}** (case #${c.number}) was ${yes ? "accepted" : "turned down"}.`).catch(() => undefined);
  return `<@${staff.id}> ${yes ? "accepted" : "turned down"} the appeal.${note}`;
}
