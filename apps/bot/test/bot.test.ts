import assert from "node:assert/strict";
import { test } from "node:test";
import type { MemberAction, MemberFacts } from "@ancile/core";
import { Store } from "@ancile/db";
import { PermissionFlagsBits as P } from "discord.js";
import { auditReason, runMemberAction, type MemberPort } from "../src/actions.ts";
import { commands } from "../src/commands/index.ts";
import { readEnv } from "../src/env.ts";
import { endDueBans, type BanPort } from "../src/tempbans.ts";

const REFUSED = new Error("refused");
const LOST = new Error("connection lost");
const facts = (id: string, topRole: number, permissions = 0n): MemberFacts => ({ id, topRole, permissions, isOwner: false });
const ALL = P.ModerateMembers | P.KickMembers | P.BanMembers;

function setup(o: { fail?: Error; dm?: boolean; log?: boolean } = {}) {
  const steps: string[] = [];
  const clock = { now: 1000 };
  const store = new Store(":memory:", () => clock.now);
  const step = async (name: string) => {
    steps.push(name);
    if (o.fail) throw o.fail;
  };
  const port: MemberPort = {
    dm: async (_id, text) => {
      steps.push(`dm ${text.split("\n")[0]}`);
      return o.dm === false ? null : { retract: async () => void steps.push("retract") };
    },
    timeout: (_id, ms) => step(`timeout ${ms}`),
    kick: () => step("kick"),
    ban: (_id, _s, why) => step(`ban ${why}`),
    unban: () => step("unban"),
    quarantine: () => step("quarantine"),
    release: () => step("release"),
    refused: (e) => e === REFUSED,
    log: async (c) => (steps.push(`log ${c.status}`), o.log ?? true),
  };
  const run = (action: MemberAction, target: MemberFacts | null = facts("9", 1), actor = facts("2", 20, ALL)) =>
    runMemberAction(store, port, { guildId: "1", guildName: "G", staffName: "sam", reason: "spam", action, targetId: "9", actor, bot: facts("3", 50, ALL), target }, () => clock.now);
  return { steps, store, run, clock };
}

test("ban: DM first, then the ban, then the log", async () => {
  const { steps, store, run } = setup();
  const out = await run({ kind: "ban", ms: 60_000, deleteSeconds: 0 });
  assert.equal(out.ok, true);
  assert.deepEqual(steps, ["dm You were banned in **G** for 1 minute.", "ban Ancile case #1 by sam: spam", "log done"]);
  assert.equal(store.case("1", 1)?.status, "done");
});

test("a refused request touches nothing: no case, no DM, no call", async () => {
  const { steps, store, run } = setup();
  const out = await run({ kind: "kick" }, facts("9", 20));
  assert.equal(out.ok, false);
  assert.deepEqual(steps, []);
  assert.equal(store.casesFor("1", "9").total, 0);
});

test("when Discord says no, the case fails and the DM is taken back", async () => {
  const { steps, store, run } = setup({ fail: REFUSED });
  await assert.rejects(run({ kind: "kick" }), REFUSED);
  assert.deepEqual(steps, ["dm You were kicked in **G**.", "kick", "retract"]);
  assert.equal(store.case("1", 1)?.status, "failed");
});

test("when the answer is lost, the case stays open and a temporary ban still gets its end", async () => {
  const { steps, store, run, clock } = setup({ fail: LOST });
  await assert.rejects(run({ kind: "ban", ms: 60_000, deleteSeconds: 0 }), LOST);
  assert.equal(steps.includes("retract"), false);
  assert.equal(store.case("1", 1)?.status, "pending");
  assert.equal(store.dueTempBans().length, 0);
  clock.now = 61_000;
  assert.equal(store.dueTempBans()[0]?.caseNumber, 1);
});

test("DM off, DM closed and a broken log channel are told, not fatal", async () => {
  const off = setup();
  off.store.saveSettings("1", { dmMembers: false });
  await off.run({ kind: "warn" });
  assert.deepEqual(off.steps, ["log done"]);
  const out = await setup({ dm: false, log: false }).run({ kind: "warn" });
  assert.equal(out.ok && out.notes.length, 2);
});

test("temporary bans: ours are lifted, others are left alone, failures are retried", async () => {
  const cases: [string | null | Error, boolean, number, string[]][] = [
    [auditReason(1, "sam", "x"), true, 0, ["unban"]],
    [auditReason(12, "sam", "x"), true, 0, []],
    ["banned by hand", true, 0, []],
    [null, true, 0, []],
    [LOST, true, 1, []],
    [auditReason(1, "sam", "x"), false, 1, ["unban"]],
  ];
  for (const [reason, works, left, expected] of cases) {
    let now = 1000;
    const calls: string[] = [];
    const store = new Store(":memory:", () => now);
    store.finishBan(store.openCase({ guildId: "1", kind: "ban", targetId: "9", channelId: null, staffId: "2", reason: "x", detail: "" }), 1000);
    const port: BanPort = {
      botId: "3",
      banReason: async () => { if (reason instanceof Error) throw reason; return reason; },
      unban: async () => { calls.push("unban"); if (!works) throw LOST; },
      refused: () => false,
      log: async () => true,
    };
    const quiet = console.error;
    console.error = () => undefined;
    try { await endDueBans(store, port); } finally { console.error = quiet; }
    assert.deepEqual(calls, expected);
    assert.equal(store.dueTempBans().length, 0);
    now = 10_000_000;
    assert.equal(store.dueTempBans().length, left);
  }
});

test("commands are valid for Discord, server-only, and staff ones are hidden from members", () => {
  assert.equal(commands.size, 27);
  for (const c of commands.values()) {
    const j = c.data.toJSON() as { name: string; contexts?: number[]; default_member_permissions?: string | null };
    assert.deepEqual(j.contexts, [0], j.name);
    if (!["about", "why", "privacy"].includes(j.name)) assert.ok(BigInt(j.default_member_permissions ?? "0") > 0n, j.name);
  }
  assert.doesNotMatch(JSON.stringify([...commands.values()].map((c) => c.data.toJSON())), /\u2014/);
});

test("env: empty optional lines are fine, errors never repeat the value", () => {
  const env = readEnv({ DISCORD_TOKEN: "t", GUILD_ID: "", DATABASE_PATH: "", SOURCE_URL: "" });
  assert.deepEqual([env.GUILD_ID, env.DATABASE_PATH], [undefined, "./data/ancile.db"]);
  assert.throws(() => readEnv({}), /DISCORD_TOKEN is missing/);
  assert.throws(() => readEnv({ DISCORD_TOKEN: "t", GUILD_ID: "secret" }), (e: Error) => /GUILD_ID/.test(e.message) && !e.message.includes("secret"));
});

test("only the test bot on the test server counts as a person", async () => {
  const { isPerson } = await import("../src/context.ts");
  const env = { TEST_MEMBER_ID: "55555", GUILD_ID: "11111" } as Parameters<typeof isPerson>[0];
  assert.equal(isPerson(env, "11111", { id: "55555", bot: true }), true);
  assert.equal(isPerson(env, "22222", { id: "55555", bot: true }), false);
  assert.equal(isPerson(env, "11111", { id: "66666", bot: true }), false);
  assert.equal(isPerson({ GUILD_ID: "11111" } as typeof env, "11111", { id: "55555", bot: true }), false);
  assert.equal(isPerson(env, "22222", { id: "66666", bot: false }), true);
});

test("status: turns through hints, counts servers, and a fixed text replaces them", async () => {
  const { statusLines } = await import("../src/presence.ts");
  assert.equal(statusLines(1)[0], "Guarding 1 server");
  assert.equal(statusLines(4)[0], "Guarding 4 servers");
  assert.ok(statusLines(4).length > 1);
  assert.deepEqual(statusLines(4, "Down for repairs"), ["Down for repairs"]);
  assert.equal(statusLines(1, "x".repeat(200))[0]!.length, 128);
});
