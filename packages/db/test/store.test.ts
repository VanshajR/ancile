import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Store, type NewCase } from "../src/index.ts";

const newCase = (guildId = "1", targetId = "9"): NewCase => ({ guildId, kind: "ban", targetId, channelId: null, staffId: "2", reason: "r", detail: "" });

test("case numbers count per server, start pending, and stay inside their server", () => {
  const s = new Store(":memory:", () => 5);
  assert.deepEqual([s.openCase(newCase()).number, s.openCase(newCase()).number, s.openCase(newCase("7")).number], [1, 2, 1]);
  assert.equal(s.case("1", 1)?.status, "pending");
  assert.equal(s.case("7", 2), null);
  s.finishCase("1", 1, "x");
  s.failCase("1", 2);
  assert.deepEqual(s.casesFor("1", "9").cases.map((c) => [c.number, c.status, c.detail]), [[2, "failed", ""], [1, "done", "x"]]);
  assert.equal(s.casesFor("1", "9", 1).total, 2);
});

test("a new ban replaces the timer, a permanent ban removes it", () => {
  let now = 0;
  const s = new Store(":memory:", () => now);
  s.finishBan(s.openCase(newCase()), 100);
  s.finishBan(s.openCase(newCase()), 200);
  now = 150;
  assert.equal(s.dueTempBans().length, 0);
  now = 200;
  const [due] = s.dueTempBans();
  assert.equal(due?.caseNumber, 2);
  s.postponeTempBan({ ...due!, caseNumber: 1 }, 50);
  assert.equal(s.dueTempBans().length, 1, "an old timer must not move a newer one");
  s.postponeTempBan(due!, 50);
  assert.equal(s.dueTempBans().length, 0);
  now = 999;
  s.finishBan(s.openCase(newCase()), null);
  assert.equal(s.dueTempBans().length, 0);
});

test("notes can't be read or deleted from another server", () => {
  const s = new Store(":memory:");
  const id = s.addNote("1", "9", "2", "hi");
  assert.equal(s.notes("7", "9").length, 0);
  assert.equal(s.deleteNote("7", id), false);
  assert.equal(s.deleteNote("1", id), true);
});

test("a second lock keeps the first saved state", () => {
  const s = new Store(":memory:");
  assert.equal(s.saveLock("1", "5", { SendMessages: true }), true);
  assert.equal(s.saveLock("1", "5", { SendMessages: false }), false);
  assert.deepEqual(s.lock("5"), { SendMessages: true });
  s.dropLock("5");
  assert.equal(s.lock("5"), null);
});

test("data survives a restart, and a database from a newer version is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "ancile-"));
  const path = join(dir, "sub", "a.db");
  try {
    const a = new Store(path);
    a.saveSettings("1", { dmMembers: false });
    a.close();
    const b = new Store(path);
    assert.deepEqual(b.saveSettings("1", { logChannelId: "12345" }), { dmMembers: false, logChannelId: "12345" });
    b.close();
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA user_version = 99");
    raw.close();
    assert.throws(() => new Store(path), /newer version/);
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may still hold the refused file */ }
  }
});
