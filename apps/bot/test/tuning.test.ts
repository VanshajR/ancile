import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionsBitField } from "discord.js";
import { saveSection } from "../src/dashboard.ts";
import { onMessage } from "../src/messages.ts";
import { ACTIONS, onRequest, refusals, runSteps, undo } from "../src/operator.ts";
import { world } from "./fake.ts";

type World = ReturnType<typeof world>;
const step = (name: string, args: object) => ({ name, args: ACTIONS[name]!.args.parse(args) });
const as = (w: World, staff: any) => ({ bot: w.bot, guild: w.guild, staff, request: "x" });
const flood = async (w: World, c: any, by: any, n = 14) => { for (let k = 0; k < n; k++) await onMessage(w.bot, w.message(c, by, `hello number ${k}`)); };

test('settings: "disable anti flood for this channel" works there and nowhere else, after a yes, and can be undone', async () => {
  const plan = { do: [{ name: "channel_check", args: { channel: "50001", checks: ["flood"], on: false } }], say: "" };
  const w = world({ answers: [plan, plan] });
  w.store.saveSettings(w.guild.id, { ai: { mode: "off" } } as any);
  const m = w.message(w.general, w.admin, "<@30000> disable anti flood for this channel") as any;
  await onRequest(w.bot, m);
  assert.match(w.asked[0]!.text, /use channel_check for that channel/);
  assert.deepEqual(w.store.settings(w.guild.id).exceptions, {}, "nothing without a yes");
  m.replyMessage.press = "local:yes";
  await onRequest(w.bot, m);
  assert.deepEqual(w.store.settings(w.guild.id).exceptions, { flood: ["50001"] });

  await flood(w, w.general, w.ann);
  assert.equal(w.did.length, 0);
  // What was said there doesn't count against them elsewhere either.
  await flood(w, w.alerts, w.ann, 2);
  assert.equal(w.did.length, 0);
  await flood(w, w.alerts, w.bob);
  assert.ok(w.did.includes("timeout 20005"));
  await undo(w.bot, w.guild, w.admin, 1);
  assert.deepEqual(w.store.settings(w.guild.id).exceptions, { flood: [] });
});

test("settings: with floods allowed, the same link in several channels is still stopped", async () => {
  const w = world();
  w.store.saveSettings(w.guild.id, { ai: { mode: "off" }, exceptions: { flood: ["50001", "50002", "50004"] } } as any);
  const third = w.channel("50004", "third");
  for (const c of [w.general, w.alerts, third]) await onMessage(w.bot, w.message(c, w.ann, "look https://github.com/x"));
  assert.ok(w.did.includes("timeout 20004"));
});

test("settings: a single check can be off in one channel, threads included", async () => {
  const w = world();
  w.store.saveSettings(w.guild.id, { ai: { mode: "off" }, automod: { invites: true } } as any);
  await runSteps(as(w, w.admin), [step("channel_check", { channel: "50001", checks: ["invites"], on: false })]);
  const thread = w.thread("52001", "t");
  for (const c of [w.general, thread]) await onMessage(w.bot, w.message(c, w.ann, "join discord.gg/abcdef"));
  assert.equal(w.did.length, 0);
  await onMessage(w.bot, w.message(w.alerts, w.ann, "join discord.gg/abcdef"));
  assert.equal(w.did.filter((d) => d.startsWith("delete message")).length, 1);
});

test("settings: each part needs its own staff level, and some things can't be asked for at all", async () => {
  const w = world();
  (w.guild.roles.cache.get("40003") as any).permissions = new PermissionsBitField(["ManageGuild", "ManageMessages"]);
  w.store.saveSettings(w.guild.id, { access: { enabled: true, levels: [{ id: "low", name: "Low", roleIds: ["40003"] }, { id: "top", name: "Top" }], grants: { automod: "low" } } } as any);
  const mod = as(w, w.mod);
  const check = (...checks: string[]) => refusals(mod, [step("channel_check", { channel: "50001", checks, on: false })]);
  assert.deepEqual(await check("invites"), []);
  assert.match((await check("invites", "flood"))[0]!, /Top level/, "one allowed check doesn't carry the other");
  assert.match((await refusals(mod, [step("bot_setting", { key: "ai.mode", value: "off" })]))[0]!, /Top level/);
  for (const key of ["access.enabled", "trustedIds", "ai.giveRoleIds", "verifyRoleId", "quarantineRoleId"]) assert.throws(() => step("bot_setting", { key, value: true }), key);
  assert.match((await refusals(as(w, w.owner), [step("bot_setting", { key: "raid.sensitivity", value: "extreme" })]))[0]!, /can't be set/);
  assert.match((await refusals(as(w, w.owner), [step("bot_setting", { key: "logChannelId", value: "99999" })]))[0]!, /can't find/);
});

test("settings: only the owner turns anti-nuke off, by asking and on the dashboard", async () => {
  const w = world();
  const off = [step("bot_setting", { key: "antinuke.enabled", value: false })];
  assert.match((await refusals(as(w, w.admin), off))[0]!, /Only the server owner/);
  const { antinuke } = w.store.settings(w.guild.id);
  await assert.rejects(saveSection(w.bot, w.guild, w.admin, "security", { antinuke: { ...antinuke, enabled: false } }), /Only the server owner/);
  await saveSection(w.bot, w.guild, w.admin, "security", { antinuke: { ...antinuke, sensitivity: "high" } });
  const out = await runSteps(as(w, w.owner), off);
  assert.equal(w.store.settings(w.guild.id).antinuke.enabled, false);
  assert.equal(w.store.settings(w.guild.id).antinuke.sensitivity, "high");
  assert.match(out.lines[0]!, /on is now off/);
});
