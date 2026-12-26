import { fakeBrand, findInvites, findLinks, isKnown, onDomain, type Link } from "./links.ts";
import { ruleMatches, type CustomRule, type RuleInput } from "./rules.ts";
import type { AiMode, Settings } from "./settings.ts";
import { findSlur, fold } from "./words.ts";

export interface Hit {
  /** Shown to staff and to the author. */
  why: string;
  action: "delete" | "timeout" | "report";
  /** For "timeout". */
  ms?: number;
}

export interface Findings {
  hit: Hit | null;
  /** Reasons to look closer. Never enough to act on. */
  odd: string[];
  /** Links that should be followed. */
  open: Link[];
}

export interface Lookups {
  /** On the phishing list. */
  isScamHost(host: string): boolean;
  /** Invites that lead to this same server. */
  ownInvites: ReadonlySet<string>;
}

const DAY = 86_400_000;
/** Things that run when opened. Nobody shares these innocently often enough to be worth the risk. */
const RUNS = /\.(?:exe|scr|com|pif|bat|cmd|msi|vbs|vbe|jse|wsf|hta|ps1|lnk|reg|cpl|jar|iso|img|vhd|scf|appx|msix)$/i;
const LURE = /(?:free|gift|giveaway|claim|airdrop)[^\n]{0,40}(?:nitro|steam|robux|crypto|btc|eth)|(?:nitro|steam|robux)[^\n]{0,40}(?:free|gift|giveaway|claim)|withdraw(?:al)? success|casino bonus|double your/;
const HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064]/g;

export function dangerousName(name: string): string | null {
  if (/[\u202a-\u202e]/.test(name)) return "The file name hides its real ending";
  if (/\.(?:pdf|png|jpe?g|gif|txt|docx?|mp[34])\s*\.[a-z0-9]{2,4}$/i.test(name) && RUNS.test(name)) return "A program dressed up as a document or picture";
  return RUNS.test(name) ? "A file that runs a program when opened" : null;
}

/** The checks that need no network. The first match wins; the order is by how sure and how bad it is. */
export function checkMessage(m: RuleInput, s: Settings, rules: readonly CustomRule[], look: Lookups): Findings {
  const a = s.automod;
  const links = findLinks(m.content);
  const allowed = (h: string) => a.allowDomains.some((d) => onDomain(h, d));
  const unknown = links.filter((l) => !isKnown(l.host) && !allowed(l.host));
  const done = (hit: Hit): Findings => ({ hit, odd: [], open: [] });

  if (a.scams) {
    for (const l of unknown) {
      if (look.isScamHost(l.host)) return done({ why: `Known scam site: ${l.host}`, action: "timeout", ms: DAY });
      const brand = fakeBrand(l.host);
      if (brand) return done({ why: `${l.host} pretends to be ${brand}`, action: "timeout", ms: DAY });
    }
  }
  if (a.files) for (const f of m.fileNames) {
    const why = dangerousName(f);
    if (why) return done({ why, action: "delete" });
  }
  if (a.slurs) {
    const word = findSlur(m.content);
    if (word) return done({ why: "Slur", action: "delete" });
  }
  if (a.invites && findInvites(m.content).some((c) => !look.ownInvites.has(c.toLowerCase()))) return done({ why: "Invite to another server", action: "delete" });
  for (const r of rules) if (ruleMatches(r, m)) return done({ why: `Server rule: ${r.name}`, action: r.action, ...(r.action === "timeout" && { ms: 3_600_000 }) });

  const odd: string[] = [];
  if (unknown.length) odd.push("link to an unfamiliar site");
  if (LURE.test(fold(m.content))) odd.push("wording typical for scams");
  if ((m.content.match(HIDDEN)?.length ?? 0) > 3) odd.push("hidden characters");
  return { hit: null, odd, open: a.followLinks ? unknown.slice(0, 5) : [] };
}

// --- What the AI may lead to ---

export const CATEGORIES = ["spam", "scam", "harassment", "hate", "sexual", "minors", "violence", "threat", "self_harm", "illegal", "personal_info", "server_rule", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

export interface AiVerdict {
  breaks: "yes" | "no" | "unsure";
  category: Category;
  severity: "low" | "medium" | "high";
  why: string;
}

/** People decide these, whatever the settings say. */
const HUMAN_ONLY: ReadonlySet<Category> = new Set(["threat", "self_harm", "minors"]);

export interface AiDecision {
  remove: boolean;
  timeoutMs: number;
  card: boolean;
}

/** Turns an AI opinion into an action. The AI never picks one, and nothing here can kick or ban. */
export function decide(v: AiVerdict, o: { mode: AiMode; maxTimeoutHours: number }): AiDecision {
  const nothing = { remove: false, timeoutMs: 0, card: false };
  if (o.mode === "off" || v.breaks === "no") return nothing;
  // The one thing that can't stay up while staff are asleep.
  if (v.category === "minors") return { remove: v.breaks === "yes", timeoutMs: 0, card: true };
  if (v.breaks === "unsure" || HUMAN_ONLY.has(v.category) || o.mode === "suggest") return { ...nothing, card: true };
  return { remove: true, timeoutMs: v.severity === "high" ? Math.min(12, o.maxTimeoutHours) * 3_600_000 : 0, card: false };
}
