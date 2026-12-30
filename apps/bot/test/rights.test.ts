import assert from "node:assert/strict";
import { test } from "node:test";
import { capabilityNames, type PermissionName } from "@ancile/core";
import { PermissionFlagsBits, PermissionsBitField, type GuildMember } from "discord.js";
import { menuSchema } from "../src/menus.ts";
import { ACTIONS, capabilityOf, needsYes, onRequest, refusals, runSteps, undo } from "../src/operator.ts";
import { world } from "./fake.ts";

// Who may do what through a request: every action, against every permission it needs.

type World = ReturnType<typeof world>;
const step = (name: string, args: object) => ({ name, args: ACTIONS[name]!.args.parse(args) });
const as = (w: World, staff: GuildMember) => ({ bot: w.bot, guild: w.guild, staff, request: "x" });
const request = (w: World, by: GuildMember, text: string) => w.message(w.general, by, `<@30000> ${text}`) as any;
const lastEdit = (m: any) => m.edits.at(-1);

const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
const CHANNEL: PermissionName[] = ["ViewChannel"];
/** Everything a person needs in Discord for each step. Taking any one away has to stop it. */
const NEEDS: Record<string, { args: object; needs: PermissionName[] }> = {
  delete_messages: { args: { messages: [{ channel: "50001", id: "60001" }] }, needs: [...CHANNEL, "ManageMessages"] },
  slowmode: { args: { channel: "50001", seconds: 1 }, needs: [...CHANNEL, "ManageChannels"] },
  lock: { args: { channel: "50001" }, needs: [...CHANNEL, "ManageChannels"] },
  unlock: { args: { channel: "50001" }, needs: [...CHANNEL, "ManageChannels"] },
  create_channel: { args: { name: "x", read_only: true }, needs: ["ManageChannels", "ManageRoles"] },
  edit_channel: { args: { channel: "50001", name: "y" }, needs: [...CHANNEL, "ManageChannels"] },
  delete_channel: { args: { channel: "50001" }, needs: [...CHANNEL, "ManageChannels"] },
  channel_access: { args: { channel: "50001", role: "10000", send: "deny", allow: ["AttachFiles"] }, needs: [...CHANNEL, "ManageRoles", "SendMessages", "AttachFiles"] },
  create_role: { args: { name: "x" }, needs: ["ManageRoles"] },
  edit_role: { args: { role: "40005", name: "y", above: "40004" }, needs: ["ManageRoles"] },
  delete_role: { args: { role: "40005" }, needs: ["ManageRoles"] },
  role_permissions: { args: { role: "40004", add: ["KickMembers"] }, needs: ["ManageRoles", "KickMembers"] },
  give_role: { args: { role: "40004", users: ["20005"] }, needs: ["ManageRoles"] },
  take_role: { args: { role: "40004", users: ["20005"] }, needs: ["ManageRoles"] },
  send_message: { args: { channel: "50001", text: "x" }, needs: [...CHANNEL, "SendMessages", "ManageMessages"] },
  role_menu: { args: { channel: "50001", menu: menuSchema.parse({ title: "x", items: [{ roleId: "40004", label: "x", emoji: null }] }) }, needs: [...CHANNEL, "SendMessages", "ManageRoles"] },
  restore: { args: { ids: ["50009"] }, needs: ["Administrator"] },
  voice_disconnect: { args: { users: ["20005"] }, needs: [...CHANNEL, "MoveMembers"] },
  voice_move: { args: { users: ["20005"], to: "51002" }, needs: [...CHANNEL, "MoveMembers", "Connect"] },
  voice_mute: { args: { users: ["20005"], mute: true, deafen: true }, needs: [...CHANNEL, "MuteMembers", "DeafenMembers"] },
  nickname: { args: { user: "20005", nickname: "b" }, needs: ["ManageNicknames"] },
  pin_message: { args: { channel: "50001", message: "60001" }, needs: [...CHANNEL, "PinMessages"] },
  create_poll: { args: { channel: "50001", question: "?", answers: ["a", "b"] }, needs: [...CHANNEL, "SendMessages", "SendPolls", "ManageMessages"] },
  create_thread: { args: { channel: "50001", name: "x", private: true }, needs: [...CHANNEL, "CreatePrivateThreads"] },
  edit_thread: { args: { thread: "52001", locked: true }, needs: [...CHANNEL, "ManageThreads"] },
  delete_thread: { args: { thread: "52001" }, needs: [...CHANNEL, "ManageThreads"] },
  create_invite: { args: { channel: "50001" }, needs: [...CHANNEL, "CreateInstantInvite"] },
  delete_invites: { args: { codes: ["abc"] }, needs: ["ManageGuild"] },
  create_event: { args: { name: "x", start: inAnHour, channel: "51001" }, needs: [...CHANNEL, "Connect", "CreateEvents"] },
  delete_event: { args: { event: "53001" }, needs: ["ManageEvents"] },
  emoji: { args: { emoji: "54001", delete: true }, needs: ["ManageGuildExpressions"] },
  steal_emoji: { args: { emoji: [{ id: "900000000000000001", name: "pog" }] }, needs: ["CreateGuildExpressions"] },
  steal_sticker: { args: { stickers: [{ id: "900000000000000001", name: "pog" }] }, needs: ["CreateGuildExpressions"] },
  sticker: { args: { sticker: "55001", delete: true }, needs: ["ManageGuildExpressions"] },
  channel_check: { args: { channel: "50001", checks: ["flood"], on: false }, needs: [...CHANNEL, "ManageGuild"] },
  bot_setting: { args: { key: "ai.mode", value: "auto" }, needs: ["ManageGuild"] },
  lockdown: { args: { on: true }, needs: ["ManageGuild"] },
  edit_server: { args: { name: "New" }, needs: ["ManageGuild"] },
};
const ON_PEOPLE: Record<string, PermissionName> = {
  warn: "ModerateMembers", timeout: "ModerateMembers", untimeout: "ModerateMembers", kick: "KickMembers", ban: "BanMembers", unban: "BanMembers", quarantine: "ManageRoles", release: "ManageRoles",
};
/** Two permissions of which one is enough. */
const EITHER: Partial<Record<string, PermissionName[]>> = { create_event: ["ManageEvents"] };

function full(): World {
  const w = world();
  // Nothing comes from @everyone, so each permission is really tested.
  w.guild.roles.everyone.permissions = new PermissionsBitField(0n) as any;
  w.store.saveSettings(w.guild.id, { ai: { giveRoleIds: ["40004"] } } as any);
  w.voice("51001", "Lounge", ["20005"]);
  w.voice("51002", "Music");
  w.thread("52001", "a thread");
  (w.guild.scheduledEvents.cache as any).set("53001", { id: "53001", name: "Party" });
  (w.guild.emojis.cache as any).set("54001", { id: "54001", name: "hi" });
  (w.guild.stickers.cache as any).set("55001", { id: "55001", name: "wave" });
  return w;
}
let next = 0;
const holder = (w: World, permissions: PermissionName[]) => {
  const n = String(next++).padStart(3, "0");
  w.role(`41${n}`, `Tester ${n}`, 25, permissions);
  return w.member(`21${n}`, `tester${n}`, [`41${n}`]);
};
const ALL = (Object.keys(PermissionFlagsBits) as PermissionName[]).filter((p) => p !== "Administrator");
/** Discord has two names for some bits. */
const without = (...gone: PermissionName[]) => ALL.filter((p) => !gone.some((g) => PermissionFlagsBits[g] === PermissionFlagsBits[p]));

test("rights: each step needs exactly its Discord permissions, and no other permission makes up for a missing one", async () => {
  const w = full();
  assert.deepEqual([...Object.keys(NEEDS), ...Object.keys(ON_PEOPLE)].sort(), Object.keys(ACTIONS).sort(), "a step has no rights test");
  for (const [name, { args, needs }] of Object.entries(NEEDS)) {
    const s = step(name, args);
    assert.deepEqual(await refusals(as(w, holder(w, needs)), [s]), [], `${name} with ${needs}`);
    assert.ok(ACTIONS[name]!.describe(s.args, w.guild).length > 5);
    for (const p of needs) {
      if (p === "Administrator") {
        assert.equal((await refusals(as(w, holder(w, ALL)), [s])).length, 1, `${name} without Administrator`);
        continue;
      }
      const who = holder(w, without(p, ...(EITHER[name] ?? [])));
      assert.equal((await refusals(as(w, who), [s])).length, 1, `${name} without ${p}`);
      // Also when a plan gets as far as running.
      assert.equal((await runSteps(as(w, who), [s])).failed, true, `${name} run without ${p}`);
    }
  }
  w.store.saveQuarantine(w.guild.id, "20005", ["40004"]);
  for (const [name, p] of Object.entries(ON_PEOPLE)) {
    const out = await runSteps(as(w, holder(w, without(p))), [step(name, { users: ["20005"], length: "1h" })]);
    assert.match(out.lines[0]!, /Not done for .*You need the/, `${name} without ${p}`);
  }
  assert.deepEqual(w.did, []);
});

test("rights: every step has a staff level ability, and a level below it is refused with every permission in hand", async () => {
  const w = full();
  const low = holder(w, ALL);
  const role = [...low.roles.cache.keys()].find((x) => x !== w.guild.id)!;
  for (const name of Object.keys(ACTIONS)) {
    const s = step(name, NEEDS[name]?.args ?? { users: ["20005"], length: "1h" });
    const cap = capabilityOf(s);
    assert.ok(cap && capabilityNames.includes(cap), name);
    w.store.saveSettings(w.guild.id, { access: { enabled: true, levels: [{ id: "low", name: "Low", roleIds: [role] }, { id: "top", name: "Top" }], grants: { [cap]: "top" } } } as any);
    assert.match((await refusals(as(w, low), [s]))[0]!, /needs the Top level/, name);
    assert.match((await runSteps(as(w, low), [s])).lines[0]!, /needs the Top level/, `${name} run`);
  }
  assert.deepEqual(w.did, []);
});

test("rights: someone who loses their role or level, or leaves, while the preview waits can't finish", async () => {
  const w = full();
  const s = [step("delete_channel", { channel: "50001" })];
  const gone = holder(w, ALL);
  assert.deepEqual(await refusals(as(w, gone), s), []);
  (w.guild.members.cache as any).delete(gone.id);
  assert.match((await runSteps(as(w, gone), s)).lines[0]!, /isn't in this server any more/);

  // Discord hands out a new member object; the one from the request still has the old role.
  const old = holder(w, ALL);
  w.member(old.id, "demoted");
  assert.equal((await runSteps(as(w, old), s)).failed, true);
  assert.deepEqual(w.did, []);
});

test("rights: a channel, voice channel or private thread the asker can't see doesn't exist for them", async () => {
  const w = world({ answers: [{ look: { name: "voice", args: {} } }, { look: { name: "find_messages", args: { channel: "52002" } } }, { look: { name: "threads", args: {} } }, { say: "ok" }] });
  w.role("40010", "Voice mod", 21, ["MoveMembers", "MuteMembers", "ManageMessages"]);
  const m = w.member("20010", "vmod", ["40010"]);
  w.voice("51001", "Lounge", ["20005"]);
  w.voice("51003", "Admin room", ["20001"], ["20010"]);
  const secret = w.thread("52002", "staff matters", true, ["20001"]);
  w.message(secret, w.admin, "the code is 1234");
  assert.match((await refusals(as(w, m), [step("voice_disconnect", { users: ["20001"] })]))[0]!, /voice channel you can see/);
  // Together with someone who can be moved, the hidden one is still left alone.
  assert.match((await runSteps(as(w, m), [step("voice_disconnect", { users: ["20001", "20005"] })])).lines[0]!, /<@20005> disconnected.*\nNot done for <@20001>: not in a voice channel you can see/);
  assert.deepEqual(w.did, ["disconnect 20005"]);
  await onRequest(w.bot, request(w, m, "who is in voice?"));
  const heard = w.asked.map((q) => q.text).join();
  assert.ok(!heard.includes("Admin room") && !heard.includes("1234") && !heard.includes("staff matters"));
});

test("rights: case history is only looked up for those who could open it with /case", async () => {
  const look = { look: { name: "person", args: { user: "20005" } } };
  const w = world({ answers: [look, { say: "ok" }, look, { say: "ok" }] });
  await runSteps(as(w, w.mod), [step("warn", { users: ["20005"], reason: "rude to carl" })]);
  await onRequest(w.bot, request(w, holder(w, ["ManageNicknames"]), "tell me about bob"));
  assert.ok(!w.asked.at(-1)!.text.includes("rude to carl"));
  await onRequest(w.bot, request(w, w.mod, "tell me about bob"));
  assert.ok(w.asked.at(-1)!.text.includes("rude to carl"));
});

test("rights: rank counts for nicknames and roles; nobody hands out channel permissions they lack", async () => {
  const w = full();
  const m = holder(w, without("MentionEveryone"));
  assert.match((await refusals(as(w, m), [step("nickname", { user: "20001", nickname: "x" })]))[0]!, /level with or above yours/);
  assert.match((await refusals(as(w, m), [step("nickname", { user: "20000", nickname: "x" })]))[0]!, /owner/);
  assert.match((await refusals(as(w, m), [step("edit_role", { role: "40005", above: "40002" })]))[0]!, /above your highest/);
  assert.match((await refusals(as(w, m), [step("channel_access", { channel: "50001", user: m.id, allow: ["MentionEveryone"] })]))[0]!, /don't have in that channel: Mention Everyone/);
  assert.match((await refusals(as(w, m), [step("channel_access", { channel: "50001", user: "20005", allow: ["ManageRoles"] })]))[0]!, /Only administrators/);
  assert.throws(() => step("channel_access", { channel: "50001", role: "10000", allow: ["Administrator"] }));
});

test("rights: the bot says beforehand when it is the one missing a permission", async () => {
  const w = full();
  (w.guild.roles.cache.get("40001") as any).permissions = new PermissionsBitField(["ViewChannel"]);
  assert.match((await refusals(as(w, w.admin), [step("voice_disconnect", { users: ["20005"] })]))[0]!, /I need the Move Members permission/);
});

// --- Voice ---

test('voice: "kick everyone who is in a vc" empties the voice channels and kicks nobody from the server', async () => {
  const w = world({ answers: [{ look: { name: "voice", args: {} } }, { do: [{ name: "voice_disconnect", args: { users: ["20004", "20005"] } }], say: "" }] });
  w.voice("51001", "Lounge", ["20004"]);
  w.voice("51002", "Music", ["20005"]);
  const m = request(w, w.owner, "kick everyone who is in a vc");
  await onRequest(w.bot, m);
  assert.match(w.asked[0]!.text, /means voice_disconnect/);
  assert.match(w.asked[1]!.text, /"username":"ann".*"username":"bob"/s);
  assert.deepEqual(w.did, ["disconnect 20004", "disconnect 20005"]);
  assert.equal(lastEdit(m).embeds[0].data.title, "Done");
});

test("voice: a crowd needs a yes; moves and mutes can be undone, each person to where they were", async () => {
  const w = world();
  w.voice("51001", "Lounge", ["20004"]);
  w.voice("51002", "Music", ["20005"]);
  w.voice("51003", "Stage");
  assert.equal(needsYes([step("voice_disconnect", { users: ["20001", "20002", "20003", "20004", "20005", "20006"] })], false, w.guild), true);
  const r = as(w, w.admin);
  const back = async (steps: any[]) => undo(w.bot, w.guild, w.admin, w.store.addUndo(w.guild.id, w.admin.id, steps));
  const moved = await runSteps(r, [step("voice_move", { users: ["20004", "20005"], to: "51003" })]);
  await back(moved.undo);
  assert.deepEqual(w.did, ["move 20004 to 51003", "move 20005 to 51003", "move 20004 to 51001", "move 20005 to 51002"]);
  w.did.length = 0;
  w.guild.voiceStates.cache.get("20005")!.serverMute = true;
  // Bob was muted already, so Undo leaves that alone.
  await back((await runSteps(r, [step("voice_mute", { users: ["20004", "20005"], mute: true })])).undo);
  assert.deepEqual(w.did, ["voice 20004 mute=true deaf=undefined", "voice 20005 mute=true deaf=undefined", "voice 20004 mute=false deaf=undefined"]);
});
