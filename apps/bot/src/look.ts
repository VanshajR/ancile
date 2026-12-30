import { judge } from "@ancile/ai";
import { checkMessage, customRuleSchema, findLinks, isPicturePage, ruleApplies, type AiVerdict, type CustomRule, type Hit, type RuleInput, settingsIn } from "@ancile/core";
import type { Message } from "discord.js";
import type { FileReport } from "../../inspector/src/file.ts";
import type { LinkReport } from "../../inspector/src/link.ts";
import type { Bot } from "./context.ts";

const NSFW_SURE = 0.85;
const NSFW_ODD = 0.5;
const MAX_FILE = 25 * 1024 * 1024;

export const inputOf = (m: Message<true>): RuleInput => ({
  content: m.content,
  channelId: m.channelId,
  parentId: m.channel.isThread() ? m.channel.parentId : null,
  roleIds: m.member ? [...m.member.roles.cache.keys()] : [],
  fileNames: m.attachments.map((a) => a.name),
});

export function rulesOf(bot: Bot, guildId: string): { id: number; rule: CustomRule }[] {
  return bot.store.rules(guildId).flatMap(({ id, json }) => {
    const r = customRuleSchema.safeParse(json);
    return r.success ? [{ id, rule: r.data }] : [];
  });
}

/** The settings that count where this message was posted. */
export const settingsAt = (bot: Bot, m: Message<true>) => settingsIn(bot.store.settings(m.guildId), placesOf(m));
export const placesOf = (m: Message<true>) => [m.channelId, m.channel.isThread() ? m.channel.parentId : null];

const adult = (m: Message<true>) => {
  const c = m.channel.isThread() ? m.channel.parent : m.channel;
  return Boolean(c && "nsfw" in c && c.nsfw);
};

/** The fixed checks. Instant, and enough for most messages. */
export function quickLook(bot: Bot, m: Message<true>, input = inputOf(m)) {
  const own = new Set([...m.guild.invites.cache.keys(), m.guild.vanityURLCode ?? ""].map((c) => c.toLowerCase()));
  return checkMessage(input, settingsAt(bot, m), rulesOf(bot, m.guildId).map((r) => r.rule), { isScamHost: (h) => bot.services.scams.has(h), ownInvites: own });
}

export interface DeepLook {
  hit: Hit | null;
  facts: string[];
  /** Something is off, so the AI should read it. */
  odd: boolean;
  images: string[];
}

function linkFacts(l: LinkReport): { facts: string[]; odd: boolean } {
  const facts = [`Link ${l.hops[0]?.slice(0, 200)} ${l.hops.length > 1 ? `leads to ${l.hops.at(-1)?.slice(0, 200)}` : ""} (${l.end}${l.status ? `, ${l.status}` : ""})`.replace("  ", " ")];
  if (l.title) facts.push(`Its page is titled "${l.title.slice(0, 150)}"`);
  if (l.text) facts.push(`Page text: ${l.text.slice(0, 700)}`);
  if (l.login) facts.push("The page asks for a password");
  if (l.scripted) facts.push("The page jumps elsewhere by script; I can't see where");
  if (l.domainAgeDays !== null && l.domainAgeDays < 60) facts.push(`The site was registered only ${l.domainAgeDays} days ago`);
  if (l.file) facts.push(`It is a download: ${l.file.type}`);
  const odd = l.login || l.scripted || l.end === "blocked" || l.end === "too many hops" || (l.domainAgeDays !== null && l.domainAgeDays < 60) || (l.file?.danger.length ?? 0) > 0;
  return { facts, odd };
}

/** Opens links and files. Takes seconds, so it runs after the quick look has let the message stand. */
export async function deepLook(bot: Bot, m: Message<true>, everything: boolean): Promise<DeepLook> {
  const s = settingsAt(bot, m);
  const out: DeepLook = { hit: null, facts: [], odd: false, images: [] };
  if (!bot.services.inspects) return out;
  const wantPictures = s.automod.nsfw || everything || s.ai.mode !== "off";
  const quick = quickLook(bot, m);
  const links = [...quick.open, ...(wantPictures ? findLinks(m.content).filter((l) => isPicturePage(l.host)) : [])].slice(0, 5);
  const files = [...m.attachments.values()].filter((a) => a.size <= MAX_FILE).slice(0, 10);
  const [linkReports, fileReports] = await Promise.all([
    Promise.all(links.map((l) => bot.services.link(l.url))),
    Promise.all(s.automod.files || wantPictures ? files.map((a) => bot.services.file(a.id, a.url, a.name)) : []),
  ]);

  const take = (hit: Hit) => (out.hit ??= hit);
  const pictures: FileReport[] = [];
  const seeFile = (f: FileReport, where: string) => {
    if (f.danger.length) {
      out.facts.push(`${where}: ${f.danger.join("; ")}`);
      out.odd = true;
      // A locked archive is worth a look, not a deletion: people do share those.
      if (s.automod.files && f.danger.some((d) => !d.startsWith("Archive locked") && !d.startsWith("Damaged"))) take({ why: `${where}: ${f.danger[0]}`, action: "delete" });
    }
    if (f.picture) pictures.push(f);
  };
  fileReports.forEach((f, n) => f && seeFile(f, `File ${files[n]!.name.slice(0, 80)}`));
  for (const l of linkReports) {
    if (!l) continue;
    const r = linkFacts(l);
    out.facts.push(...r.facts);
    out.odd ||= r.odd;
    // The address it ends at gets the same check as one posted openly.
    for (const hop of l.hops.slice(1)) {
      const end = checkMessage({ ...inputOf(m), content: hop, fileNames: [] }, s, [], { isScamHost: (h) => bot.services.scams.has(h), ownInvites: new Set() });
      if (end.hit) take({ ...end.hit, why: `The link leads to: ${end.hit.why}` });
    }
    if (l.file) seeFile(l.file, "Linked file");
  }

  for (const f of pictures) {
    const p = f.picture!;
    if (p.nsfw !== null && !adult(m)) {
      if (p.nsfw >= NSFW_SURE && s.automod.nsfw) take({ why: "Sexual picture outside an adult channel", action: "delete" });
      if (p.nsfw >= NSFW_ODD) {
        out.odd = true;
        out.facts.push(`A picture looks sexual (${Math.round(p.nsfw * 100)}%)`);
      }
    }
    const words = [p.text, ...p.qr].filter(Boolean).join("\n");
    if (p.text) out.facts.push(`Text in the picture: ${p.text.slice(0, 500)}`);
    if (p.qr.length) out.facts.push(`QR code in the picture: ${p.qr.join(" ").slice(0, 300)}`);
    if (words) {
      const inside = quickLook(bot, m, { ...inputOf(m), content: words, fileNames: [] });
      // Reading text from pictures makes mistakes, so only a clear hit counts and a slur goes to people.
      if (inside.hit) take({ ...inside.hit, why: `In the picture: ${inside.hit.why}`, action: inside.hit.why === "Slur" ? "report" : inside.hit.action });
      if (inside.odd.length) out.odd = true;
    }
    out.images.push(...p.frames);
  }
  out.images = out.images.slice(0, 8);
  return out;
}

const clip = (s: string) => s.slice(0, 500);

/** Null when there is no AI, no budget, or no usable answer. */
export async function askJudge(bot: Bot, m: Message<true>, deep: Pick<DeepLook, "facts" | "images">, report: string | null): Promise<AiVerdict | null> {
  const p = bot.services.judge;
  const s = settingsAt(bot, m);
  if (!p || s.ai.mode === "off" || !bot.services.hasBudget(m.guildId)) return null;
  const before = await m.channel.messages.fetch({ before: m.id, limit: 8 }).catch(() => null);
  const input = inputOf(m);
  const r = await bot.services.ask(m.guildId, () =>
    judge(p, {
      rules: s.ai.rules,
      policies: rulesOf(bot, m.guildId).flatMap(({ rule }) => (rule.match.kind === "ai" && ruleApplies(rule, input) ? [{ name: rule.name, policy: rule.match.policy }] : [])),
      examples: bot.store.examples(m.guildId),
      channel: { name: m.channel.name, adult: adult(m) },
      before: [...(before?.values() ?? [])].reverse().map((b) => ({ author: b.author.username, text: clip(b.content) })),
      message: { author: m.author.username, text: m.content },
      facts: deep.facts,
      images: deep.images,
      report,
    }),
  );
  return r?.verdict ?? null;
}
