import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionFlagsBits as P } from "discord-api-types/v10";
import { diffSnapshots, gainsDanger, HeatWatch, NukeWatch, RaidWatch, remapSnapshot, snapshotSchema, spamTimeout, suspicion, type Join, type MessageFacts, type NukeKind, type Snapshot } from "../src/index.ts";

const T = 1_700_000_000_000;
const DAY = 86_400_000;
const normal = { sensitivity: "normal", trusted: false } as const;
const acts = (w: NukeWatch, kind: NukeKind, n: number, gap: number, o: { sensitivity: "low" | "normal" | "high"; trusted: boolean } = normal, from = T) => {
  for (let i = 0; i < n; i++) {
    const hit = w.record("g", "u", { kind, targetId: String(i), at: from + i * gap }, o);
    if (hit) return { after: i + 1, hit };
  }
  return null;
};

test("nuke: fast deletes trip early, normal tidying doesn't", () => {
  assert.equal(acts(new NukeWatch(), "channelDelete", 50, 300)?.after, 5);
  assert.equal(acts(new NukeWatch(), "channelDelete", 4, 1000), null);
  assert.equal(acts(new NukeWatch(), "ban", 50, 500)?.after, 10);
  assert.equal(acts(new NukeWatch(), "prune", 1, 0)?.after, 1);
  assert.equal(acts(new NukeWatch(), "everyoneGrant", 1, 0)?.after, 1);
});

test("nuke: mixing kinds adds up, and going slowly is caught within the hour", () => {
  const w = new NukeWatch();
  let hit = null;
  for (const kind of ["channelDelete", "roleDelete", "webhookCreate", "ban", "channelDelete", "roleDelete"] as const) hit ??= w.record("g", "u", { kind, targetId: "1", at: T }, normal);
  assert.ok(hit);
  const slow = acts(new NukeWatch(), "channelDelete", 50, 100_000);
  assert.equal(slow?.after, 13);
  assert.equal(slow?.hit.length, 13);
});

test("nuke: trust and sensitivity move the limit, people and servers are counted apart", () => {
  assert.equal(acts(new NukeWatch(), "channelDelete", 50, 300, { sensitivity: "normal", trusted: true })?.after, 15);
  assert.equal(acts(new NukeWatch(), "channelDelete", 50, 300, { sensitivity: "high", trusted: false })?.after, 3);
  const w = new NukeWatch();
  for (let i = 0; i < 4; i++) for (const [g, u] of [["a", "1"], ["a", "2"], ["b", "1"]]) assert.equal(w.record(g!, u!, { kind: "channelDelete", targetId: null, at: T }, normal), null);
});

test("nuke: only a NEW dangerous permission counts", () => {
  assert.equal(gainsDanger(0n, P.Administrator), true);
  assert.equal(gainsDanger(P.BanMembers, P.BanMembers | P.SendMessages), false);
  assert.equal(gainsDanger(P.Administrator, 0n), false);
});

const join = (i: number, o: Partial<Join> = {}): Join => ({ userId: String(i), name: `person${"abcdefghijklmnopqrstuvwxyz"[i % 26]}${i}`.split("").reverse().join(""), hasAvatar: true, createdAt: T - 900 * DAY - i * 9 * DAY, at: T + i * 500, ...o });
const bot = (i: number): Join => join(i, { name: `raider${i}`, hasAvatar: false, createdAt: T - DAY / 2 });

test("raid: a wave of fresh accounts trips once and names all of them", () => {
  const w = new RaidWatch();
  const out = Array.from({ length: 10 }, (_, i) => w.record("g", bot(i), "normal"));
  assert.deepEqual(out.map((v) => v.started), [false, false, false, false, false, false, true, false, false, false]);
  assert.deepEqual(out[6]!.act, ["0", "1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(out[7]!.act, ["7"]);
  assert.deepEqual(w.record("g", join(50), "normal").act, [], "an ordinary member joining during a raid is left alone");
});

test("raid: a rush of ordinary members is not a raid, and it ends by itself", () => {
  const w = new RaidWatch();
  for (let i = 0; i < 200; i++) assert.equal(w.record("g", join(i, { at: T + i * 100 }), "high").started, false);
  const r = new RaidWatch();
  for (let i = 0; i < 7; i++) r.record("g", bot(i), "normal");
  assert.equal(r.active("g", T + 60_000), true);
  assert.equal(r.active("g", T + 11 * 60_000), false);
});

test("raid: one sign by itself is never enough", () => {
  assert.ok(suspicion(join(1, { hasAvatar: false }), []) < 50);
  assert.ok(suspicion(join(1, { createdAt: T }), []) < 50);
});

let n = 0;
const msg = (content: string, at: number, o: Partial<MessageFacts> = {}): MessageFacts => ({ id: String(++n), channelId: "c", authorId: "u", content, attachments: [], mentions: 0, links: 0, at: T + at, ...o });
const first = (list: MessageFacts[], s: "low" | "normal" | "high" = "normal") => {
  const w = new HeatWatch();
  for (const [i, m] of list.entries()) {
    const v = w.record("g", m, s);
    if (v.trip) return { trip: v.trip, after: i + 1, messages: v.messages.length };
  }
  return null;
};

test("heat: what still arrives after a stop is only deleted, and only when someone was really stopped", () => {
  const w = new HeatWatch();
  const flood = Array.from({ length: 5 }, (_, i) => msg("buy my stuff right now", i * 100));
  const at = flood.findIndex((m) => {
    const v = w.record("g", m, "normal");
    if (v.trip) w.stop("g", m, v.messages);
    return v.trip;
  });
  assert.equal(w.dealtWith(flood[0]!.id), true);
  const late = msg("one more", 1000);
  assert.deepEqual([at, w.record("g", late, "normal")], [3, { trip: "late", messages: [{ id: late.id, channelId: "c" }] }]);
  assert.equal(w.dealtWith(late.id), true);
  assert.equal(w.record("g", msg("back again", 60_000), "normal").trip, null);
  w.sweep(T + 600_000);
  assert.equal(w.dealtWith(late.id), false);
  const staff = new HeatWatch();
  for (const i of [0, 1, 2, 3]) staff.record("g", msg("buy my stuff right now", i * 100), "normal");
  assert.equal(staff.record("g", msg("next", 500), "normal").trip, null);
});

test("heat: chatting is fine, flooding and repeating are not", () => {
  assert.equal(first(Array.from({ length: 60 }, (_, i) => msg(`message number ${i} about something`, i * 2000))), null);
  assert.equal(first(Array.from({ length: 6 }, (_, i) => msg("lol", i * 700))), null);
  assert.equal(first(Array.from({ length: 30 }, (_, i) => msg(`word ${i}`, i * 200)))?.trip, "spam");
  const same = first(Array.from({ length: 30 }, (_, i) => msg("buy my stuff right now", i * 1000)));
  assert.ok(same && same.after <= 5 && same.messages === same.after);
  assert.equal(first([msg("hi", 0, { mentions: 10 }), msg("hi", 500, { mentions: 10 })])?.trip, "spam");
});

test("heat: the same link in three channels is a hacked account", () => {
  const post = (c: string, at: number) => msg("free stuff https://x.example", at, { channelId: c, links: 1 });
  assert.deepEqual(first([post("a", 0), post("b", 9000), post("c", 20_000)]), { trip: "hacked", after: 3, messages: 3 });
  assert.equal(first([post("a", 0), post("a", 20_000), post("a", 40_000)]), null);
  assert.equal(first([msg("good morning", 0, { channelId: "a" }), msg("good morning", 9000, { channelId: "b" }), msg("good morning", 18_000, { channelId: "c" })]), null);
});

test("spam timeouts grow and stop growing", () => {
  assert.deepEqual([0, 1, 4, 99].map((i) => spamTimeout(i) / 60_000), [5, 30, 10_080, 10_080]);
});

const snap = (): Snapshot => ({
  version: 1,
  server: { name: "S", verificationLevel: 1, contentFilter: 0, notifications: 0, systemChannelId: "10001", afkChannelId: null, afkTimeout: 60 },
  roles: [{ id: "20001", name: "Mod", color: 0, hoist: false, mentionable: false, permissions: "8", position: 1, managed: false }],
  channels: [{ id: "10001", name: "general", type: 0, parentId: null, position: 0, topic: null, nsfw: false, slowmode: 0, bitrate: null, userLimit: null, overwrites: [{ id: "20001", type: 0, allow: "1", deny: "0" }, { id: "30001", type: 1, allow: "1", deny: "0" }] }],
  emojis: [],
  members: { "30001": ["20001"] },
});

test("snapshots: the difference names what was added, removed and changed, and ignores order", () => {
  assert.deepEqual(diffSnapshots(snap(), snap()), []);
  const b = snap();
  b.channels[0]!.overwrites.reverse();
  b.channels[0]!.position = 9;
  assert.deepEqual(diffSnapshots(snap(), b), []);
  b.channels[0]!.name = "chat";
  b.roles[0]!.id = "20002";
  assert.deepEqual(diffSnapshots(snap(), b).map((c) => `${c.what} ${c.how} ${c.name} ${c.fields}`), ["role removed Mod ", "role added Mod ", "channel changed chat name"]);
});

test("snapshots: ids of remade things are followed everywhere, even in a loop", () => {
  const s = remapSnapshot(snap(), new Map([["20001", "20002"], ["20002", "20003"], ["10001", "10009"]]));
  assert.equal(s.roles[0]!.id, "20003");
  assert.deepEqual([s.channels[0]!.id, s.channels[0]!.overwrites[0]!.id, s.server.systemChannelId, s.members["30001"]], ["10009", "20003", "10009", ["20003"]]);
  remapSnapshot(snap(), new Map([["20001", "20002"], ["20002", "20001"]]));
  assert.equal(snapshotSchema.safeParse(s).success, true);
  assert.equal(snapshotSchema.safeParse({ ...s, roles: [{ id: "x" }] }).success, false);
});
