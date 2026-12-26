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
    const now = b.saveSettings("1", { logChannelId: "12345", ai: { mode: "auto" } });
    assert.deepEqual([now.dmMembers, now.logChannelId, now.ai.mode, now.ai.scan], [false, "12345", "auto", "suspicious"]);
    b.close();
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA user_version = 99");
    raw.close();
    assert.throws(() => new Store(path), /newer version/);
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may still hold the refused file */ }
  }
});

const snap = (name: string) => ({ version: 1, server: { name, verificationLevel: 0, contentFilter: 0, notifications: 0, systemChannelId: null, afkChannelId: null, afkTimeout: 60 }, roles: [], channels: [], emojis: [], members: {} }) as never;

test("backups: old ones of a kind go, hand-made ones aren't pushed out by scheduled ones", () => {
  let now = 1000;
  const s = new Store(":memory:", () => now++);
  const mine = s.addBackup("1", "manual", "keep", snap("mine"));
  for (let n = 0; n < 20; n++) s.addBackup("1", "auto", "", snap(`a${n}`));
  assert.equal(s.backups("1").length, 15);
  assert.equal(s.backup("1")?.server.name, "a19");
  assert.equal(s.backup("1", mine)?.server.name, "mine");
  assert.equal(s.backup("2", mine), null);
});

test("cards: one per thing, the first press wins, other servers can't touch them", () => {
  const s = new Store(":memory:");
  const id = s.addCard("1", "review", "m1", { authorId: "9" })!;
  assert.equal(s.addCard("1", "review", "m1", {}), null);
  assert.equal(s.closeCard("2", id, "ok", "2"), false);
  assert.equal(s.closeCard("1", id, "ok", "2"), true);
  assert.equal(s.closeCard("1", id, "ban", "3"), false);
  s.reopenCard("1", id);
  assert.equal(s.closeCard("1", id, "ban", "3"), true);
});

test("undo steps are handed out once and only for a day", () => {
  let now = 0;
  const s = new Store(":memory:", () => now);
  const a = s.addUndo("1", "2", [1]);
  const b = s.addUndo("1", "2", [2]);
  assert.equal(s.takeUndo("2", a), null);
  assert.deepEqual(s.takeUndo("1", a), [1]);
  assert.equal(s.takeUndo("1", a), null);
  now = 86_400_001;
  assert.equal(s.takeUndo("1", b), null);
});

test("evidence ends by itself, and erasing a person leaves nothing about them", () => {
  let now = 0;
  const s = new Store(":memory:", () => now);
  s.openCase(newCase());
  s.saveEvidence("1", 1, { text: "secret words" }, 30);
  s.addNote("1", "9", "2", "note");
  s.addReport({ guildId: "1", messageId: "5", reporterId: "8", authorId: "9", reason: "x" });
  s.addCard("1", "review", "5", { authorId: "9", text: "secret words" });
  s.addCard("1", "appeal", "1", { number: 1, userId: "9" });
  s.addCard("1", "review", "6", { authorId: "7" });
  assert.deepEqual(s.evidence("1", 1), { text: "secret words" });
  s.eraseUser("1", "9");
  assert.deepEqual([s.evidence("1", 1), s.card("1", 1), s.card("1", 2), s.notes("1", "9"), s.casesFor("1", "9").total], [null, null, null, [], 0]);
  assert.ok(s.card("1", 3));
  s.saveEvidence("1", 1, { text: "x" }, 30);
  now = 31 * 86_400_000;
  assert.equal(s.evidence("1", 1), null);
});
