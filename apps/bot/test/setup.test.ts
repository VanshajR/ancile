import assert from "node:assert/strict";
import { test } from "node:test";
import { careFor } from "../src/jobs.ts";
import { moderate } from "../src/moderate.ts";
import { ACTIONS, refusals } from "../src/operator.ts";
import { presses } from "../src/presses.ts";
import { hideFromQuarantine } from "../src/setup.ts";
import { world } from "./fake.ts";

type World = ReturnType<typeof world>;
const press = async (w: World, by: any, id: string, values?: string[]) => {
  const [name, ...args] = id.split(":");
  const edits: any[] = [];
  await presses[name!]!({ member: by, values, inCachedGuild: () => true, isModalSubmit: () => false, isRoleSelectMenu: () => Boolean(values), deferUpdate: async () => undefined, editReply: async (b: any) => edits.push(b) } as any, args, w.bot);
  return edits.at(-1);
};
const levels = (w: World) => Object.fromEntries(w.store.settings(w.guild.id).access.levels.map((l) => [l.id, l.roleIds]));

test("setup: joining makes the channels, then asks the owner once in the staff channel, with a guess and nothing switched on", async () => {
  const w = world();
  w.store.saveSettings(w.guild.id, { logChannelId: null, alertChannelId: null, backups: { enabled: false } });
  (w.guild.invites as any).fetch = async () => undefined;
  w.role("40010", "Trial", 15, ["ManageMessages"]);
  w.role("40011", "Head", 25, ["ManageGuild", "KickMembers"]);
  await careFor(w.bot, w.guild);
  await careFor(w.bot, w.guild);
  const cards = w.posts.filter((p) => /Set up Ancile/.test(JSON.stringify(p.body.embeds)));
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.to, w.store.settings(w.guild.id).alertChannelId);
  assert.deepEqual(cards[0]!.body.allowedMentions, { users: ["20000"] });
  assert.ok(cards[0]!.body.components.length <= 5);
  for (const c of cards[0]!.body.components) c.toJSON();
  assert.deepEqual(levels(w), { helper: ["40010"], mod: ["40003"], senior: ["40011"] });
  assert.equal(w.store.settings(w.guild.id).access.enabled, false);
  assert.ok(!w.posts.some((p) => p.to.startsWith("dm")));
});

test("setup: only the owner and administrators can use the card", async () => {
  const w = world();
  w.role("40011", "Head", 25, ["ManageGuild", "ManageRoles"]);
  const head = w.member("20011", "head", ["40011"]);
  for (const who of [w.ann, w.mod, head]) for (const id of ["setup-level:mod", "setup-levels:on", "setup-quarantine"]) await assert.rejects(press(w, who, id, ["40004"]), /Only the server owner and administrators/);
  assert.deepEqual(w.did, []);
  assert.deepEqual(w.store.settings(w.guild.id).access.levels, []);
});

test("setup: picking roles moves them between levels; levels then decide who may do what", async () => {
  const w = world();
  await assert.rejects(press(w, w.owner, "setup-level:mod", ["40003"]), /fresh card/);
  await careFor(w.bot, w.guild).catch(() => undefined);
  await press(w, w.owner, "setup-level:mod", []);
  await assert.rejects(press(w, w.owner, "setup-levels:on"), /at least one level/);
  await assert.rejects(press(w, w.owner, "setup-level:helper", ["10000"]), /@everyone/);
  await press(w, w.owner, "setup-level:helper", ["40003"]);
  await press(w, w.admin, "setup-levels:on");
  const kick = () => moderate(w.bot, w.guild, { by: w.mod, targetId: "20004", action: { kind: "kick" }, reason: "x" });
  const no = await kick();
  assert.ok(!no.ok && /needs the Mod level/.test(no.why));
  await press(w, w.owner, "setup-level:mod", ["40003"]);
  assert.deepEqual(levels(w), { helper: [], mod: ["40003"], senior: [] });
  assert.equal((await kick()).ok, true);
});

test("setup: the quarantine role is made once, hides channels old and new, is worn in quarantine and comes off on release", async () => {
  const w = world();
  await Promise.all([press(w, w.owner, "setup-quarantine"), press(w, w.owner, "setup-quarantine")]);
  assert.equal(w.did.filter((d) => d === "create role Quarantined").length, 1);
  const id = w.store.settings(w.guild.id).quarantineRoleId!;
  const later = w.channel("50009", "later");
  await hideFromQuarantine(w.bot, later);
  for (const c of w.guild.channels.cache.values()) assert.ok((c as any).permissionOverwrites.cache.get(id).deny.has("ViewChannel"), c.name);

  const bob = w.member("20012", "gamer", ["40004"]);
  const go = (kind: "quarantine" | "release") => moderate(w.bot, w.guild, { by: w.owner, targetId: bob.id, action: { kind }, reason: "x" });
  // The pretend server's roles.set only takes away, so look at what was asked for.
  assert.equal((await go("quarantine")).ok, true);
  assert.ok(w.did.includes(`only ${id} for ${bob.id}`));
  assert.deepEqual(w.store.quarantine(w.guild.id, bob.id), ["40004"]);
  await bob.roles.add(id);
  // Not to be taken off by a request about roles.
  const step = { name: "take_role", args: ACTIONS.take_role!.args.parse({ role: id, users: [bob.id] }) };
  assert.match((await refusals({ bot: w.bot, guild: w.guild, staff: w.owner, request: "x" }, [step]))[0]!, /belongs to quarantine/);
  assert.equal((await go("release")).ok, true);
  assert.deepEqual([...bob.roles.cache.keys()].sort(), ["10000", "40004"]);
});
