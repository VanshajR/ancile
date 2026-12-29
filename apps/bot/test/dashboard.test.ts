import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { handle } from "../src/dashboard.ts";
import { world } from "./fake.ts";

const SECRET = "s".repeat(40);

async function call(w: ReturnType<typeof world>, user: string, method: string, path: string, body?: unknown, secret = SECRET) {
  const req: any = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { method, url: path, headers: { "x-ancile-secret": secret, "x-ancile-user": user } });
  let status = 0, text = "";
  const res: any = { writeHead: (s: number) => void (status = s), end: (t: string) => void (text = t) };
  await handle(w.bot, SECRET, req, res);
  return { status, body: JSON.parse(text) };
}

const setup = () => {
  const w = world();
  w.guild.iconURL = () => null;
  return w;
};

test("dashboard: nothing without the secret, and members see no servers", async () => {
  const w = setup();
  assert.equal((await call(w, "20001", "GET", "/api/guilds", undefined, "wrong".repeat(8))).status, 401);
  assert.deepEqual((await call(w, "20004", "GET", "/api/guilds")).body, []);
  assert.equal((await call(w, "20004", "GET", "/api/guilds/10000")).status, 404);
});

test("dashboard: a mod reads cases but changes nothing; an admin changes settings", async () => {
  const w = setup();
  const mine = (await call(w, "20002", "GET", "/api/guilds")).body;
  assert.deepEqual(mine.map((g: any) => [g.id, g.cases, g.edit]), [["10000", true, []]]);
  assert.equal((await call(w, "20002", "GET", "/api/guilds/10000/cases")).status, 200);
  assert.equal((await call(w, "20002", "PUT", "/api/guilds/10000/settings/ai", { ai: { mode: "auto" } })).status, 403);
  const ok = await call(w, "20001", "PUT", "/api/guilds/10000/settings/ai", { ai: { ...w.store.settings("10000").ai, mode: "auto" } });
  assert.equal(ok.status, 200);
  assert.equal(w.store.settings("10000").ai.mode, "auto");
});

test("dashboard: only the part asked for is saved, bad values are refused, levels need a role first", async () => {
  const w = setup();
  const before = w.store.settings("10000");
  const r = await call(w, "20001", "PUT", "/api/guilds/10000/settings/general", { dmMembers: false, access: { enabled: true }, trustedIds: ["20004"] });
  assert.equal(r.status, 200);
  const after = w.store.settings("10000");
  assert.equal(after.dmMembers, false);
  assert.deepEqual(after.access, before.access);
  assert.deepEqual(after.trustedIds, before.trustedIds);
  assert.equal((await call(w, "20001", "PUT", "/api/guilds/10000/settings/ai", { ai: { mode: "loud" } })).status, 400);
  assert.equal((await call(w, "20001", "PUT", "/api/guilds/10000/settings/security", { verifyRoleId: "40002" })).status, 400);
  const empty = await call(w, "20001", "PUT", "/api/guilds/10000/settings/access", { access: { enabled: true, levels: [{ id: "mod", name: "Mod", roleIds: [] }] } });
  assert.equal(empty.status, 400);
});

test("dashboard: staff levels apply to the dashboard too", async () => {
  const w = setup();
  // The mod role gets Manage Server, then a level that may not touch the AI.
  (w.guild.roles.cache.get("40003") as any).permissions = new (await import("discord.js")).PermissionsBitField(["ManageGuild", "ModerateMembers", "ManageMessages"]);
  assert.equal((await call(w, "20002", "PUT", "/api/guilds/10000/settings/ai", { ai: { ...w.store.settings("10000").ai, mode: "off" } })).status, 200);
  w.store.saveSettings("10000", { access: { enabled: true, levels: [{ id: "helper", name: "Helper", roleIds: ["40003"], aiPerDay: 0 }, { id: "top", name: "Top", roleIds: ["40005"], aiPerDay: 0 }], grants: {} } } as any);
  const r = await call(w, "20002", "PUT", "/api/guilds/10000/settings/ai", { ai: { ...w.store.settings("10000").ai, mode: "auto" } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /Top/);
  // Staff levels themselves: never for a non-administrator.
  assert.equal((await call(w, "20002", "PUT", "/api/guilds/10000/settings/access", { access: { enabled: false } })).status, 403);
});
