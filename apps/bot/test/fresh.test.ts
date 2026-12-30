import assert from "node:assert/strict";
import { test } from "node:test";
import { newTrouble } from "../src/fresh.ts";
import { ACTIONS, onRequest, refusals, runSteps } from "../src/operator.ts";
import { world } from "./fake.ts";

const step = (name: string, args: object) => ({ name, args: ACTIONS[name]!.args.parse(args) });
const COLORS = [["Red", "🔴"], ["Blue", "🔵"], ["Green", "🟢"], ["Yellow", "🟡"], ["Purple", "🟣"], ["Orange", "🟠"], ["Brown", "🟤"]] as const;
const plan = () => [
  { name: "create_channel", args: { name: "color-roles", read_only: true } },
  ...COLORS.map(([name]) => ({ name: "create_role", args: { name, color: "#ff0000" } })),
  { name: "role_menu", args: { channel: "new:color-roles", menu: { title: "Pick a color", style: "reactions", max: 1, items: COLORS.map(([n, emoji]) => ({ roleId: `new:${n}`, label: n, emoji })) } } },
];

test("new things: colour roles, their channel and the reaction menu in one request, after one yes", async () => {
  const w = world({ answers: [{ do: plan(), say: "" }] });
  // Channels made here have to take reactions.
  const { create } = w.guild.channels as any;
  const reacted: string[] = [];
  (w.guild.channels as any).create = async (o: any) => {
    const c = await create(o);
    const { send } = c;
    c.send = async (b: any) => ({ ...(await send(b)), react: async (e: string) => reacted.push(e) });
    return c;
  };
  const m = w.message(w.general, w.owner, "<@30000> set up reaction roles in a new public channel and roles for color roles") as any;
  m.replyMessage.press = "local:yes";
  await onRequest(w.bot, m);
  const preview = m.edits.find((e: any) => /what I would do/.test(e.embeds?.[0]?.data?.title ?? "")).embeds[0].data.description;
  assert.match(preview, /\*\*#color-roles\*\* \(new\)/);
  assert.match(preview, /\*\*@Red\*\* \(new\)/);
  assert.doesNotMatch(preview, /new:/);
  assert.equal(m.edits.at(-1).embeds[0].data.title, "Done", m.edits.at(-1).embeds[0].data.description);
  assert.equal(w.did.filter((d) => d.startsWith("create role")).length, 7);
  assert.deepEqual(reacted, COLORS.map(([, e]) => e));
  const channel = [...w.guild.channels.cache.values()].find((c) => c.name === "color-roles")!;
  assert.match(JSON.stringify(w.posts.at(-1)), new RegExp(`"to":"${channel.id}"`));
  assert.doesNotMatch(JSON.stringify(w.posts.at(-1)), /new:/);
});

test("new things: only what an earlier step makes, only where it fits, never a person", () => {
  const role = step("create_role", { name: "Red" });
  const post = (channel: string) => step("send_message", { channel, text: "new:Red is just text here" });
  assert.deepEqual(newTrouble([step("create_channel", { name: "Color Roles" }), post("new:color-roles")]), []);
  assert.match(newTrouble([post("new:a"), step("create_channel", { name: "a" })])[0]!, /no earlier step/);
  assert.match(newTrouble([role, post("new:Red")])[0]!, /makes a channel/, "a role isn't a channel");
  assert.match(newTrouble([role, role, step("edit_role", { role: "new:Red", hoist: true })])[0]!, /unclear/);
  assert.match(newTrouble([role, step("kick", { users: ["new:Red"] })])[0]!, /can't use/);
  assert.match(newTrouble([role, step("give_role", { role: "new:Red", users: ["20004"] })])[0]!, /can't use/);
});

test("new things: rights are checked before starting, and again on the real thing", async () => {
  const w = world();
  w.role("40010", "Channels", 21, ["ManageChannels"]);
  const m = w.member("20010", "chan", ["40010"]);
  const r = { bot: w.bot, guild: w.guild, staff: m, request: "x" };
  const steps = [step("create_channel", { name: "x" }), step("channel_access", { channel: "new:x", role: "10000", view: "deny" })];
  assert.match((await refusals(r, steps))[0]!, /Manage Roles/);
  const out = await runSteps(r, steps);
  assert.equal(out.failed, true);
  assert.deepEqual(w.did, ["create channel x"]);
  // A new role can be given permissions only by someone who has them.
  w.role("40011", "Roles", 21, ["ManageRoles"]);
  const r2 = { ...r, staff: w.member("20011", "rol", ["40011"]) };
  const up = await runSteps(r2, [step("create_role", { name: "boss" }), step("role_permissions", { role: "new:boss", add: ["BanMembers"] })]);
  assert.match(up.lines.at(-1)!, /permissions you don't have yourself/);
});
