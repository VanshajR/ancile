import { z } from "zod";
import { findInvites, findLinks, onDomain } from "./links.ts";
import { matchesWord, wordPattern, type WordPattern } from "./words.ts";

const id = z.string().regex(/^\d{5,20}$/);

/** A rule staff made, by hand or from a sentence. Data only: nothing in it can run code. */
export const customRuleSchema = z.object({
  name: z.string().min(1).max(80),
  match: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("words"), patterns: z.array(z.string().min(2).max(80).regex(/[\p{L}\p{N}]/u)).min(1).max(100) }),
    z.object({ kind: z.literal("domains"), domains: z.array(z.string().max(253)).min(1).max(200), only: z.boolean().default(false) }),
    z.object({ kind: z.literal("files"), extensions: z.array(z.string().max(12)).max(50) }),
    z.object({ kind: z.literal("invites") }),
    z.object({ kind: z.literal("ai"), policy: z.string().min(5).max(600) }),
  ]),
  onlyChannels: z.array(id).max(50).default([]),
  exceptChannels: z.array(id).max(50).default([]),
  exceptRoles: z.array(id).max(50).default([]),
  action: z.enum(["delete", "timeout", "report"]).default("delete"),
});
export type CustomRule = z.infer<typeof customRuleSchema>;

export interface RuleInput {
  content: string;
  channelId: string;
  /** For threads: the channel they are in. */
  parentId: string | null;
  roleIds: string[];
  fileNames: string[];
}

const compiled = new WeakMap<CustomRule, WordPattern[]>();

export function ruleApplies(r: CustomRule, m: RuleInput): boolean {
  const here = (list: string[]) => list.includes(m.channelId) || (m.parentId !== null && list.includes(m.parentId));
  return (!r.onlyChannels.length || here(r.onlyChannels)) && !here(r.exceptChannels) && !r.exceptRoles.some((x) => m.roleIds.includes(x));
}

/** False for "ai" rules: those are for the judge. */
export function ruleMatches(r: CustomRule, m: RuleInput): boolean {
  if (!ruleApplies(r, m)) return false;
  const { match } = r;
  switch (match.kind) {
    case "words": {
      let res = compiled.get(r);
      if (!res) compiled.set(r, (res = match.patterns.map(wordPattern)));
      return res.some((p) => matchesWord(p, m.content));
    }
    case "domains": {
      const hosts = findLinks(m.content).map((l) => l.host);
      const listed = (h: string) => match.domains.some((d) => onDomain(h, d));
      return match.only ? hosts.some((h) => !listed(h)) : hosts.some(listed);
    }
    case "files":
      return m.fileNames.some((f) => !match.extensions.length || match.extensions.some((x) => f.toLowerCase().endsWith(`.${x.replace(/^\./, "").toLowerCase()}`)));
    case "invites":
      return findInvites(m.content).length > 0;
    case "ai":
      return false;
  }
}
