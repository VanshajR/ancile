import assert from "node:assert/strict";
import { test } from "node:test";
import { domainToASCII } from "node:url";
import { checkMessage, cleanDomain, customRuleSchema, decide, defaultSettings, fakeBrand, findInvites, findLinks, findSlur, isKnown, looksPersonal, matchesWord, ruleMatches, wordPattern, type AiVerdict, type RuleInput } from "../src/index.ts";

test("slurs: disguises are seen through, look-alike innocent words are not hit", () => {
  for (const bad of ["n1gg3r", "N.I.G.G.E.R", "nіggеr", "n i g g e r", "Ni g g e r", "f@ggot", "word,faggot", "niiigggaaa", "NIGER"]) assert.ok(findSlur(`well ${bad}`) || findSlur(bad), bad);
  for (const ok of ["I am from Niger and love it", "snigger at the raccoon", "a bigger niggle", "spice up your life", "go ok then", "my wet back hurts", "a chink in the armour", "nice gg everyone", "NY bigger than LA", "fagioli soup", "kikes".slice(1), "spick and span", ""]) assert.equal(findSlur(ok), null, ok);
});

test("links are found however they are wrapped", () => {
  const urls = (s: string) => findLinks(s).map((l) => l.url);
  assert.deepEqual(urls("see (https://a.example/x_(y)) and <https://b.example>, www.c.example."), ["https://a.example/x_(y)", "https://b.example/", "https://www.c.example/"]);
  assert.deepEqual(urls("[click](https://evil.example/a) ||https://z.example||"), ["https://evil.example/a", "https://z.example/"]);
  assert.deepEqual(urls("node.js and e.g. this"), []);
  assert.deepEqual(findInvites("join discord.gg/abc or DISCORD.com/invite/xyz or discord (dot) gg/qq"), ["abc", "xyz", "qq"]);
});

test("fake brands: tricks are caught, real and fan sites are not", () => {
  for (const h of ["disc0rd.com", "dlscord.gift", "discorcl.com".replace("cl", "f"), "discrod.com", "discord-nitro.example", "steamcommunlty.com", "steamcommunitty.com", domainToASCII("dıscord.com"), domainToASCII("dіscord.com"), "free-discordnitro.ru", "login.epicgarnes.com"]) assert.ok(fakeBrand(h), h);
  for (const h of ["discord.com", "cdn.discordapp.com", "discord.js.org", "discordpy.readthedocs.io", "discords.com", "discard.tech", "anilist.co", "paypay.ne.jp", "steamdb.info", "disboard.org", "concord.com"]) assert.equal(fakeBrand(h), null, h);
});

test("known sites, but not pages anyone can host on them", () => {
  assert.equal(isKnown("www.youtube.com"), true);
  assert.equal(isKnown("sites.google.com"), false);
  assert.equal(isKnown("notyoutube.com"), false);
  assert.equal(cleanDomain("https://www.Example.com/path"), "example.com");
  assert.equal(cleanDomain("*.example.com"), "example.com");
  assert.equal(cleanDomain("hello"), null);
});

test("one-time links are recognised", () => {
  assert.equal(looksPersonal("https://a.example/?token=abcdefabcdefabcdef"), true);
  assert.equal(looksPersonal("https://a.example/unsubscribe/5"), true);
  assert.equal(looksPersonal("https://a.example/watch?v=dQw4w9WgXcQ&code=5"), false);
});

const input = (content: string, o: Partial<RuleInput> = {}): RuleInput => ({ content, channelId: "11111", parentId: null, roleIds: [], fileNames: [], ...o });
const rule = (r: object) => customRuleSchema.parse({ name: "x", ...r });

test("staff words match whole words, with * as a wildcard, and can't break the pattern", () => {
  const m = (p: string, s: string) => matchesWord(wordPattern(p), s);
  assert.equal(m("t.co", "see anilist.co now"), false);
  assert.equal(m("*coin*", "buy DOGECOINS today"), true);
  assert.equal(m("free nitro", "FREE   n1tro"), true);
  assert.equal(m("cat", "concatenate"), false);
  assert.equal(m("(a+)+$", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!"), false);
  assert.deepEqual([m("*t.co", "anilist.co"), m("a*b*c", "axxbyyc"), m("a*b*c", "axxbyycd"), m("a*b*b", "abxb"), m("foo* bar", "food  bar!"), m("foo* bar", "food rebar"), m("*", "...")], [true, true, false, true, true, false, false]);
  assert.deepEqual([m("pre*", "prefix"), m("pre*", "pre"), m("*fix", "x prefix."), m("*fix", "fixed"), m("дур*", "дурак"), m("a*a", "a")], [true, true, true, false, true, false]);
});

test("staff words: same answers as a plain regular expression, and no pattern can freeze the bot", () => {
  const letters = "ab. ";
  const any = (from: string, n: number, seed: number) => Array.from({ length: n }, (_, k) => from[Math.floor(Math.abs(Math.sin(seed * 31 + k * 7)) * 1000) % from.length]).join("");
  for (let seed = 1; seed < 3000; seed++) {
    const p = any("ab*.", 1 + (seed % 5), seed);
    if (!/[ab]/.test(p)) continue;
    const text = any(letters, 12, seed + 0.5);
    const re = new RegExp(`(?<!\\w)${p.replace(/\*+/g, "*").split("*").map((x) => x.replace(/\./g, "\\.")).join("\\w*")}(?!\\w)`);
    assert.equal(matchesWord(wordPattern(p), text), re.test(text), `${p} in "${text}"`);
  }
  const t = performance.now();
  for (const [p, s] of [["*a*a*a*a*b", "a"], ["*a*b*a*b*a*b*c", "ab"], ["*a*a*a*a*a*a*b", "a "], ["a*.a*.a*b", "a."]] as const) matchesWord(wordPattern(p), s.repeat(4000 / s.length));
  assert.ok(performance.now() - t < 1000, `took ${performance.now() - t} ms`);
});

test("rules respect channels, threads and roles", () => {
  const r = rule({ match: { kind: "words", patterns: ["spoiler"] }, exceptChannels: ["22222"], exceptRoles: ["33333"] });
  assert.equal(ruleMatches(r, input("a spoiler")), true);
  assert.equal(ruleMatches(r, input("a spoiler", { channelId: "22222" })), false);
  assert.equal(ruleMatches(r, input("a spoiler", { parentId: "22222" })), false);
  assert.equal(ruleMatches(r, input("a spoiler", { roleIds: ["33333"] })), false);
  const only = rule({ match: { kind: "domains", domains: ["ok.example"], only: true } });
  assert.deepEqual(["https://sub.ok.example", "https://bad.example", "no link"].map((s) => ruleMatches(only, input(s))), [false, true, false]);
});

const look = { isScamHost: (h: string) => h === "listed.example", ownInvites: new Set(["ours"]) };
const check = (m: RuleInput, change: Partial<ReturnType<typeof defaultSettings>["automod"]> = {}) => {
  const s = defaultSettings();
  return checkMessage(m, { ...s, automod: { ...s.automod, ...change } }, [], look);
};

test("message check: sure things act, unsure things are only looked at", () => {
  assert.equal(check(input("https://listed.example/a")).hit?.action, "timeout");
  assert.equal(check(input("https://listed.example/a"), { allowDomains: ["listed.example"] }).hit, null);
  assert.equal(check(input("hi", { fileNames: ["invoice.pdf.exe"] })).hit?.why, "A program dressed up as a document or picture");
  assert.equal(check(input("hi", { fileNames: ["cat.png"] })).hit, null);
  assert.equal(check(input("discord.gg/other")).hit, null);
  assert.equal(check(input("discord.gg/other"), { invites: true }).hit?.action, "delete");
  assert.equal(check(input("discord.gg/OURS"), { invites: true }).hit, null);
  const f = check(input("claim your free nitro https://new.example/x"));
  assert.deepEqual([f.hit, f.odd.length, f.open.length], [null, 2, 1]);
  assert.deepEqual(check(input("https://youtube.com/watch?v=1")), { hit: null, odd: [], open: [] });
});

test("AI verdicts: only auto mode acts, some topics always go to people, nothing kicks or bans", () => {
  const v = (o: Partial<AiVerdict> = {}): AiVerdict => ({ breaks: "yes", category: "harassment", severity: "high", why: "", ...o });
  const auto = { mode: "auto", maxTimeoutHours: 6 } as const;
  assert.deepEqual(decide(v(), auto), { remove: true, timeoutMs: 6 * 3_600_000, card: false });
  assert.deepEqual(decide(v({ severity: "low" }), auto), { remove: true, timeoutMs: 0, card: false });
  assert.deepEqual(decide(v(), { ...auto, mode: "suggest" }), { remove: false, timeoutMs: 0, card: true });
  assert.deepEqual(decide(v({ breaks: "unsure" }), auto), { remove: false, timeoutMs: 0, card: true });
  for (const category of ["threat", "self_harm"] as const) assert.deepEqual(decide(v({ category }), auto), { remove: false, timeoutMs: 0, card: true });
  assert.deepEqual(decide(v({ category: "minors" }), { ...auto, mode: "suggest" }), { remove: true, timeoutMs: 0, card: true });
  assert.deepEqual(decide(v(), { ...auto, mode: "off" }), { remove: false, timeoutMs: 0, card: false });
});
