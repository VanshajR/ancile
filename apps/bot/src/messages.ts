import { decide, findLinks, ruleApplies, type AiVerdict, type Hit } from "@ancile/core";
import type { Message, PartialMessage } from "discord.js";
import { askStaff, isStaff, removeMessage } from "./cards.ts";
import { isPerson, type Bot } from "./context.ts";
import { askJudge, deepLook, inputOf, placesOf, quickLook, rulesOf, settingsAt } from "./look.ts";
import { moderate } from "./moderate.ts";
import { deleteMessages, onHeat } from "./security.ts";

function exempt(bot: Bot, m: Message<true>): boolean {
  const a = bot.store.settings(m.guildId).automod;
  const parent = m.channel.isThread() ? m.channel.parentId : null;
  return isStaff(m.member) || a.ignoreChannelIds.some((c) => c === m.channelId || c === parent) || Boolean(m.member?.roles.cache.hasAny(...a.ignoreRoleIds));
}

async function act(bot: Bot, m: Message<true>, hit: Hit, facts: string[] = []): Promise<void> {
  if (hit.action === "report") {
    await askStaff(bot, m, { title: "Needs a look", verdict: null, facts: [hit.why, ...facts] });
    return;
  }
  const timeout = hit.action === "timeout";
  await removeMessage(bot, m, hit.why, { tell: !timeout });
  if (timeout) await moderate(bot, m.guild, { by: "bot", targetId: m.author.id, action: { kind: "timeout", ms: hit.ms ?? 3_600_000 }, reason: hit.why });
}

/** Carries out what the settings allow for an AI verdict. True when the message was removed. */
export async function applyVerdict(bot: Bot, m: Message<true>, v: AiVerdict, facts: string[], title: string, report?: { reason: string; count: string }): Promise<boolean> {
  const s = settingsAt(bot, m);
  const d = decide(v, { mode: s.ai.mode, maxTimeoutHours: s.ai.maxTimeoutHours });
  const minors = v.category === "minors";
  // The card first: once the message is gone, its text can't be read again.
  if (d.card) await askStaff(bot, m, { title, verdict: v, facts, hide: minors, ...(report && { report }) });
  let removed = false;
  if (d.remove) removed = await removeMessage(bot, m, `${v.why} (decided by AI)`, { keepEvidence: !minors, tell: !d.timeoutMs });
  if (d.timeoutMs) await moderate(bot, m.guild, { by: "bot", targetId: m.author.id, action: { kind: "timeout", ms: d.timeoutMs }, reason: `${v.why} (decided by AI)` });
  return removed;
}

export async function onMessage(bot: Bot, m: Message<true>): Promise<void> {
  const s = bot.store.settings(m.guildId);
  const free = exempt(bot, m);
  if (s.heat.enabled) {
    const v = bot.heat.record(
      m.guildId,
      {
        id: m.id, channelId: m.channelId, authorId: m.author.id, content: m.content, at: m.createdTimestamp,
        attachments: m.attachments.map((a) => `${a.name}:${a.size}`),
        mentions: m.mentions.users.size + m.mentions.roles.size * 2 + (m.mentions.everyone ? 5 : 0),
        links: findLinks(m.content).length,
      },
      s.heat.sensitivity,
      (s.exceptions.flood ?? []).some((c) => placesOf(m).includes(c)),
    );
    // Staff may talk fast. A staff account that suddenly posts one link everywhere is stopped like any other.
    if (v.trip === "hacked" || (v.trip === "spam" && !free)) return onHeat(bot, m, v);
    if (v.trip === "late") return void (await deleteMessages(m.guild, v.messages));
  }
  if (!free) await check(bot, m);
}

export async function onEdit(bot: Bot, before: Message | PartialMessage, m: Message): Promise<void> {
  // Discord also sends this when it adds a preview. Only a change of text counts.
  if (!m.inGuild() || !isPerson(bot.env, m.guildId, m.author) || m.webhookId || !m.editedTimestamp || (!before.partial && before.content === m.content)) return;
  if (!exempt(bot, m)) await check(bot, m);
}

async function check(bot: Bot, m: Message<true>): Promise<void> {
  const s = settingsAt(bot, m);
  const quick = quickLook(bot, m);
  if (quick.hit) return act(bot, m, quick.hit);

  const input = inputOf(m);
  const reads = s.ai.mode !== "off" && s.ai.scan !== "reports" && bot.services.judge !== null;
  const policy = reads && rulesOf(bot, m.guildId).some((r) => r.rule.match.kind === "ai" && ruleApplies(r.rule, input));
  const deep = await deepLook(bot, m, reads && s.ai.scan === "all");
  if (deep.hit) return act(bot, m, deep.hit, deep.facts);

  const flags = reads ? await bot.services.flags(m.content, deep.images) : [];
  if (flags.length) deep.facts.push(`Another classifier flagged: ${flags.join(", ")}`);
  // An unfamiliar link that was opened and looks ordinary is no longer odd.
  const odd = quick.odd.filter((o) => !(o === "link to an unfamiliar site" && bot.services.inspects && !deep.odd));
  if (!reads || !(s.ai.scan === "all" || policy || odd.length || deep.odd || flags.length)) return;
  const verdict = await askJudge(bot, m, { facts: [...odd, ...deep.facts], images: deep.images }, null);
  // It can turn out to be part of a flood while the AI was still reading.
  if (bot.heat.dealtWith(m.id)) return;
  if (verdict) await applyVerdict(bot, m, verdict, deep.facts, "Needs a look");
  else if (deep.odd || flags.length) await askStaff(bot, m, { title: "Needs a look (AI not available)", verdict: null, facts: deep.facts });
}
