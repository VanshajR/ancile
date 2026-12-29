import assert from "node:assert/strict";
import { test } from "node:test";
import { accessSchema, commandCapability, mayUse, neededLevel } from "../src/access.ts";

const levels = accessSchema.parse({
  enabled: true,
  levels: [
    { id: "helper", name: "Helper", roleIds: ["111111"] },
    { id: "mod", name: "Mod", roleIds: ["222222"], aiPerDay: 5 },
    { id: "senior", name: "Senior", roleIds: ["333333"] },
  ],
  grants: { "ai.ask": "mod" },
});
const who = (...roleIds: string[]) => ({ isOwner: false, isAdmin: false, roleIds });

test("access: off or empty means Discord permissions alone decide", () => {
  assert.equal(mayUse(accessSchema.parse({}), who(), "ban").ok, true);
  assert.equal(mayUse({ ...levels, enabled: false }, who(), "ban").ok, true);
});

test("access: everyday moderation is open to every level, the rest to the top one, unless chosen", () => {
  assert.equal(mayUse(levels, who("111111"), "timeout").ok, true);
  assert.equal(mayUse(levels, who("111111"), "ban").ok, false);
  assert.equal(mayUse(levels, who("333333"), "ban").ok, true);
  assert.equal(neededLevel(levels, "ai.ask"), 1);
  assert.equal(mayUse(levels, who("111111"), "ai.ask").ok, false);
  const v = mayUse(levels, who("222222"), "ai.ask");
  assert.ok(v.ok && v.aiPerDay === 5);
});

test("access: the highest level a member has counts; no level, no access; owner and admins always", () => {
  assert.equal(mayUse(levels, who("111111", "333333"), "backups").ok, true);
  const none = mayUse(levels, who("999999"), "warn");
  assert.ok(!none.ok && /staff level/.test(none.why));
  assert.equal(mayUse(levels, { isOwner: true, isAdmin: false, roleIds: [] }, "backups").ok, true);
  assert.equal(mayUse(levels, { isOwner: false, isAdmin: true, roleIds: [] }, "backups").ok, true);
});

test("access: a grant to a level that no longer exists falls back to the default", () => {
  const a = { ...levels, grants: { ban: "gone" } };
  assert.equal(neededLevel(a, "ban"), 2);
});

test("access: commands map to abilities, members' own commands to none", () => {
  assert.equal(commandCapability("ban", null), "ban");
  assert.equal(commandCapability("note", "add"), "records.write");
  assert.equal(commandCapability("note", "list"), "records.read");
  assert.equal(commandCapability("ai", "test"), "ai.ask");
  assert.equal(commandCapability("why", null), null);
});
