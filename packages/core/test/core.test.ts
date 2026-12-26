import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionFlagsBits as P } from "discord-api-types/v10";
import { auditServer, BOT_NEEDS, checkChannelAction, checkMemberAction, formatDuration, parseDuration, settingsSchema, type MemberAction, type MemberFacts, type RoleFacts } from "../src/index.ts";

const ALL_MOD = P.ManageRoles | P.ModerateMembers | P.KickMembers | P.BanMembers;
const who = (id: string, topRole: number, permissions = 0n, isOwner = false): MemberFacts => ({ id, topRole, permissions, isOwner });
const bot = who("bot", 50, ALL_MOD);
const mod = who("mod", 20, ALL_MOD);
const member = who("m", 1);
const check = (action: MemberAction, o: Partial<{ actor: MemberFacts; bot: MemberFacts; target: MemberFacts | null; targetId: string }> = {}) => {
  const target = o.target === undefined ? member : o.target;
  return checkMemberAction({ action, actor: o.actor ?? mod, bot: o.bot ?? bot, target, targetId: o.targetId ?? target?.id ?? "gone" });
};
const why = (v: ReturnType<typeof check>) => (v.ok ? "allowed" : v.why);

const ACTIONS: MemberAction[] = [
  { kind: "warn" }, { kind: "timeout", ms: 60_000 }, { kind: "untimeout" }, { kind: "kick" }, { kind: "ban", ms: null, deleteSeconds: 0 }, { kind: "unban" },
  { kind: "quarantine" }, { kind: "release" },
];

for (const a of ACTIONS) {
  test(`${a.kind}: a mod may act on a lower member, someone without the permission may not`, () => {
    assert.equal(why(check(a)), "allowed");
    assert.match(why(check(a, { actor: who("x", 20) })), /You need/);
    assert.match(why(check(a, { actor: who("x", 20, P.ManageMessages | P.ManageGuild) })), /You need/);
  });
  test(`${a.kind}: rank, owner, self and the bot are protected`, () => {
    assert.match(why(check(a, { target: who("p", 20) })), /level with or above yours/);
    assert.match(why(check(a, { target: who("p", 30) })), /level with or above yours/);
    assert.match(why(check(a, { actor: who("adm", 20, P.Administrator), target: who("p", 30) })), /level with or above yours/);
    assert.match(why(check(a, { target: who("o", 0, 0n, true) })), /server owner/);
    assert.match(why(check(a, { target: mod })), /yourself/);
    assert.match(why(check(a, { target: bot })), /myself/);
  });
  if (a.kind !== "warn") test(`${a.kind}: the bot's own rank and permissions count, even for the owner`, () => {
    const owner = who("o", 0, 0n, true);
    assert.match(why(check(a, { actor: owner, target: who("p", 50) })), /level with or above mine/);
    assert.match(why(check(a, { actor: owner, bot: who("bot", 50) })), /I need/);
    assert.equal(why(check(a, { actor: owner, target: who("p", 49) })), "allowed");
  });
}

test("someone who isn't in the server can only be banned or unbanned", () => {
  for (const a of ACTIONS) assert.equal(check(a, { target: null }).ok, a.kind === "ban" || a.kind === "unban", a.kind);
});

test("limits on lengths, and administrators can't be timed out", () => {
  const day = 86_400_000;
  assert.equal(why(check({ kind: "timeout", ms: 28 * day })), "allowed");
  for (const ms of [28 * day + 1, 0, -1, NaN]) assert.match(why(check({ kind: "timeout", ms })), /28 days/);
  for (const ms of [0, NaN, Infinity]) assert.match(why(check({ kind: "ban", ms, deleteSeconds: 0 })), /5 years/);
  for (const deleteSeconds of [-1, 604_801, NaN]) assert.match(why(check({ kind: "ban", ms: null, deleteSeconds })), /7 days/);
  assert.match(why(check({ kind: "timeout", ms: day }, { target: who("a", 5, P.Administrator) })), /Administrator/);
});

test("facts about the wrong person are refused loudly", () => {
  assert.throws(() => check({ kind: "kick" }, { targetId: "other" }));
});

test("channel actions need the right permission on both sides", () => {
  const full = who("bot", 50, P.ViewChannel | P.ReadMessageHistory | P.ManageMessages | P.ManageChannels | P.ManageRoles);
  assert.equal(checkChannelAction("purge", who("a", 1, P.ManageMessages), full).ok, true);
  assert.equal(checkChannelAction("lock", who("a", 1, P.ManageMessages), full).ok, false);
  assert.equal(checkChannelAction("lock", who("a", 1, P.ManageChannels), full).ok, true);
  const v = checkChannelAction("purge", who("a", 1, P.Administrator), who("bot", 50, P.ViewChannel));
  assert.match(v.ok ? "" : v.why, /Read Message History, Manage Messages/);
});

test("durations", () => {
  const good: [string, number][] = [["90s", 90_000], ["10m", 600_000], ["1h30m", 5_400_000], ["2 days", 172_800_000], [" 1W ", 604_800_000], ["1h 5 min", 3_900_000]];
  for (const [text, ms] of good) assert.equal(parseDuration(text), ms, text);
  for (const text of ["", "10", "m", "0m", "-5m", "1.5h", "10 months", "5mo", "1h foo", "forever", "9999999d"]) assert.equal(parseDuration(text), null, text);
  assert.equal(formatDuration(5_400_000), "1 hour 30 minutes");
  assert.equal(formatDuration(0), "0 seconds");
});

test("settings: defaults fill gaps, a bad channel is refused", () => {
  const s = settingsSchema.parse({ raid: { action: "ban" } });
  assert.deepEqual([s.logChannelId, s.raid.action, s.raid.enabled, s.ai.mode], [null, "ban", true, "suggest"]);
  assert.throws(() => settingsSchema.parse({ logChannelId: "general" }));
});

test("server check finds weak spots and stays quiet on a tidy server", () => {
  const role = (id: string, position: number, permissions = 0n, botId: string | null = null): RoleFacts => ({ id, name: id, position, permissions, isEveryone: id === "everyone", botId });
  const strong = who("bot", 50, BOT_NEEDS.reduce((n, p) => n | P[p], 0n));
  const tidy = { bot: strong, roles: [role("everyone", 0), role("mods", 10, P.BanMembers), role("ancile", 50, 0n, "bot")], verificationLevel: 2, staffNeed2fa: true };
  assert.deepEqual(auditServer(tidy), []);
  const text = auditServer({
    bot: who("bot", 5), verificationLevel: 0, staffNeed2fa: false,
    roles: [role("everyone", 0, P.Administrator), role("music", 9, P.Administrator, "b2")],
  }).map((f) => `${f.level} ${f.text}`).join("\n");
  for (const part of [/problem I'm missing/, /problem @everyone has Administrator/, /can't act on.*music/, /Bots with Administrator: music/, /two-factor/, /verification/]) assert.match(text, part);
});
