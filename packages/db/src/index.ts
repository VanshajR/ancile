import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import { remapSnapshot, settingsSchema, snapshotSchema, type ActionKind, type Settings, type Snapshot } from "@ancile/core";

/** Append only: a released step is never edited, a change is a new step. */
const MIGRATIONS = [
  `CREATE TABLE settings (guild_id TEXT PRIMARY KEY, json TEXT NOT NULL) STRICT;
   CREATE TABLE cases (
     guild_id TEXT NOT NULL,
     number INTEGER NOT NULL,
     kind TEXT NOT NULL,
     status TEXT NOT NULL,
     target_id TEXT,
     channel_id TEXT,
     staff_id TEXT NOT NULL,
     reason TEXT NOT NULL,
     detail TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (guild_id, number)
   ) STRICT;
   CREATE INDEX cases_target ON cases (guild_id, target_id, number);
   CREATE TABLE temp_bans (
     guild_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     case_number INTEGER NOT NULL,
     due_at INTEGER NOT NULL,
     PRIMARY KEY (guild_id, user_id)
   ) STRICT;
   CREATE INDEX temp_bans_due ON temp_bans (due_at);
   CREATE TABLE notes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     guild_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     staff_id TEXT NOT NULL,
     text TEXT NOT NULL,
     created_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX notes_user ON notes (guild_id, user_id, id);
   CREATE TABLE channel_locks (channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, previous TEXT NOT NULL) STRICT;`,
  `CREATE TABLE backups (
     id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL,
     created_at INTEGER NOT NULL, data BLOB NOT NULL
   ) STRICT;
   CREATE INDEX backups_guild ON backups (guild_id, id);
   CREATE TABLE id_map (guild_id TEXT NOT NULL, old_id TEXT NOT NULL, new_id TEXT NOT NULL, PRIMARY KEY (guild_id, old_id)) STRICT;
   CREATE TABLE emoji_images (guild_id TEXT NOT NULL, id TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (guild_id, id)) STRICT;
   CREATE TABLE quarantines (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, roles TEXT NOT NULL, PRIMARY KEY (guild_id, user_id)) STRICT;
   CREATE TABLE evidence (guild_id TEXT NOT NULL, case_number INTEGER NOT NULL, json TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (guild_id, case_number)) STRICT;
   CREATE TABLE cards (
     id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL,
     status TEXT NOT NULL, closed_by TEXT, created_at INTEGER NOT NULL, UNIQUE (guild_id, kind, key)
   ) STRICT;
   CREATE TABLE reports (
     guild_id TEXT NOT NULL, message_id TEXT NOT NULL, reporter_id TEXT NOT NULL, author_id TEXT NOT NULL, reason TEXT NOT NULL,
     outcome TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (guild_id, message_id, reporter_id)
   ) STRICT;
   CREATE TABLE rules (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, json TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
   CREATE TABLE examples (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, text TEXT NOT NULL, verdict TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
   CREATE TABLE ai_usage (guild_id TEXT NOT NULL, day INTEGER NOT NULL, tokens INTEGER NOT NULL, PRIMARY KEY (guild_id, day)) STRICT;
   CREATE TABLE menus (message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, json TEXT NOT NULL) STRICT;
   CREATE TABLE temp_roles (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, role_id TEXT NOT NULL, due_at INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id, role_id)) STRICT;
   CREATE TABLE undos (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, staff_id TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;`,
  `CREATE TABLE ai_asks (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, day INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id, day)) STRICT;`,
];

/** auto = on schedule, live = after a change, before = ahead of a big action, manual = asked for. */
export type BackupKind = "auto" | "live" | "before" | "manual";
const KEEP: Record<BackupKind, number> = { auto: 14, live: 3, before: 5, manual: 20 };

export interface BackupInfo {
  id: number;
  kind: BackupKind;
  note: string;
  createdAt: number;
}

export interface TempRole {
  guildId: string;
  userId: string;
  roleId: string;
}

export interface Card<T = unknown> {
  id: number;
  guildId: string;
  kind: string;
  key: string;
  data: T;
  status: string;
  closedBy: string | null;
}

/** Settings may be changed one group at a time: groups are merged, not replaced. */
export type SettingsChange = { [K in keyof Settings]?: Settings[K] extends unknown[] | null | string | boolean ? Settings[K] : Settings[K] extends object ? Partial<Settings[K]> : Settings[K] };

const DAY_MS = 86_400_000;

/** "pending" is written before Discord is asked, so an action cut off by a crash still leaves a trace. */
export type CaseStatus = "pending" | "done" | "failed";

export interface NewCase {
  guildId: string;
  kind: ActionKind;
  targetId: string | null;
  channelId: string | null;
  staffId: string;
  reason: string;
  /** Short facts such as the length of a timeout. */
  detail: string;
}

export interface Case extends NewCase {
  number: number;
  status: CaseStatus;
  createdAt: number;
}

export interface TempBan {
  guildId: string;
  userId: string;
  caseNumber: number;
  dueAt: number;
}

export interface Note {
  id: number;
  staffId: string;
  text: string;
  createdAt: number;
}

type Row = Record<string, unknown>;

const toCase = (r: Row): Case => ({
  guildId: r.guild_id as string,
  number: r.number as number,
  kind: r.kind as ActionKind,
  status: r.status as CaseStatus,
  targetId: r.target_id as string | null,
  channelId: r.channel_id as string | null,
  staffId: r.staff_id as string,
  reason: r.reason as string,
  detail: r.detail as string,
  createdAt: r.created_at as number,
});

export class Store {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(path: string, now: () => number = Date.now) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#now = now;
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    this.#migrate();
  }

  #migrate(): void {
    const { user_version: at } = this.#db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (at > MIGRATIONS.length) throw new Error("This database was made by a newer version of Ancile. Update the bot, or restore an older copy.");
    for (let i = at; i < MIGRATIONS.length; i++) {
      this.#tx(() => this.#db.exec(`${MIGRATIONS[i]}; PRAGMA user_version = ${i + 1};`));
    }
  }

  #tx<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const out = work();
      this.#db.exec("COMMIT");
      return out;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  close(): void {
    this.#db.close();
  }

  settings(guildId: string): Settings {
    const row = this.#db.prepare("SELECT json FROM settings WHERE guild_id = ?").get(guildId) as { json: string } | undefined;
    return settingsSchema.parse(row ? JSON.parse(row.json) : {});
  }

  saveSettings(guildId: string, change: SettingsChange): Settings {
    const merged: Record<string, unknown> = { ...this.settings(guildId) };
    for (const [k, v] of Object.entries(change)) {
      const old = merged[k];
      const group = v && old && typeof v === "object" && typeof old === "object" && !Array.isArray(v);
      merged[k] = group ? { ...old, ...v } : v;
    }
    const next = settingsSchema.parse(merged);
    this.#db.prepare("INSERT INTO settings VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET json = excluded.json").run(guildId, JSON.stringify(next));
    return next;
  }

  openCase(c: NewCase): Case {
    return this.#tx(() => {
      const row = this.#db
        .prepare(
          `INSERT INTO cases SELECT ?1, COALESCE(MAX(number), 0) + 1, ?2, 'pending', ?3, ?4, ?5, ?6, ?7, ?8
           FROM cases WHERE guild_id = ?1 RETURNING *`,
        )
        .get(c.guildId, c.kind, c.targetId, c.channelId, c.staffId, c.reason, c.detail, this.#now());
      return toCase(row as Row);
    });
  }

  failCase(guildId: string, number: number): void {
    this.#setStatus(guildId, number, "failed");
  }

  finishCase(guildId: string, number: number, detail?: string): void {
    this.#setStatus(guildId, number, "done");
    if (detail !== undefined) this.#db.prepare("UPDATE cases SET detail = ? WHERE guild_id = ? AND number = ?").run(detail, guildId, number);
  }

  /** Closes a ban or unban together with its timer: a new ban always replaces the timer of an older one. */
  finishBan(c: Case, dueAt: number | null): void {
    this.#tx(() => {
      this.#setStatus(c.guildId, c.number, "done");
      this.dropTempBan(c.guildId, c.targetId!);
      if (dueAt !== null) this.setTempBan(c.guildId, c.targetId!, c.number, dueAt);
    });
  }

  setTempBan(guildId: string, userId: string, caseNumber: number, dueAt: number): void {
    this.#db.prepare("INSERT OR REPLACE INTO temp_bans VALUES (?, ?, ?, ?)").run(guildId, userId, caseNumber, dueAt);
  }

  #setStatus(guildId: string, number: number, status: CaseStatus): void {
    this.#db.prepare("UPDATE cases SET status = ? WHERE guild_id = ? AND number = ?").run(status, guildId, number);
  }

  case(guildId: string, number: number): Case | null {
    const row = this.#db.prepare("SELECT * FROM cases WHERE guild_id = ? AND number = ?").get(guildId, number);
    return row ? toCase(row as Row) : null;
  }

  casesFor(guildId: string, targetId: string, limit = 10): { total: number; cases: Case[] } {
    const { n } = this.#db.prepare("SELECT COUNT(*) AS n FROM cases WHERE guild_id = ? AND target_id = ?").get(guildId, targetId) as { n: number };
    const rows = this.#db.prepare("SELECT * FROM cases WHERE guild_id = ? AND target_id = ? ORDER BY number DESC LIMIT ?").all(guildId, targetId, limit);
    return { total: n, cases: (rows as Row[]).map(toCase) };
  }

  /** Newest first, for the dashboard. */
  recentCases(guildId: string, before: number | null, limit = 25): Case[] {
    const rows = this.#db.prepare("SELECT * FROM cases WHERE guild_id = ? AND number < ? ORDER BY number DESC LIMIT ?").all(guildId, before ?? Number.MAX_SAFE_INTEGER, limit);
    return (rows as Row[]).map(toCase);
  }

  setReason(guildId: string, number: number, reason: string): void {
    this.#db.prepare("UPDATE cases SET reason = ? WHERE guild_id = ? AND number = ?").run(reason, guildId, number);
  }

  dueTempBans(): TempBan[] {
    const rows = this.#db.prepare("SELECT * FROM temp_bans WHERE due_at <= ? ORDER BY due_at LIMIT 50").all(this.#now()) as Row[];
    return rows.map((r) => ({ guildId: r.guild_id as string, userId: r.user_id as string, caseNumber: r.case_number as number, dueAt: r.due_at as number }));
  }

  /** The case number guards against touching a newer ban that replaced this one meanwhile. */
  postponeTempBan(b: TempBan, byMs: number): void {
    this.#db.prepare("UPDATE temp_bans SET due_at = ? WHERE guild_id = ? AND user_id = ? AND case_number = ?").run(this.#now() + byMs, b.guildId, b.userId, b.caseNumber);
  }

  dropTempBan(guildId: string, userId: string): void {
    this.#db.prepare("DELETE FROM temp_bans WHERE guild_id = ? AND user_id = ?").run(guildId, userId);
  }

  addNote(guildId: string, userId: string, staffId: string, text: string): number {
    return Number(this.#db.prepare("INSERT INTO notes (guild_id, user_id, staff_id, text, created_at) VALUES (?, ?, ?, ?, ?)").run(guildId, userId, staffId, text, this.#now()).lastInsertRowid);
  }

  notes(guildId: string, userId: string, limit = 10): Note[] {
    const rows = this.#db.prepare("SELECT * FROM notes WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?").all(guildId, userId, limit) as Row[];
    return rows.map((r) => ({ id: r.id as number, staffId: r.staff_id as string, text: r.text as string, createdAt: r.created_at as number }));
  }

  deleteNote(guildId: string, id: number): boolean {
    return this.#db.prepare("DELETE FROM notes WHERE guild_id = ? AND id = ?").run(guildId, id).changes > 0;
  }

  /** False when the channel is already locked: the first saved state is the real one and must not be overwritten. */
  saveLock(guildId: string, channelId: string, previous: unknown): boolean {
    return this.#db.prepare("INSERT OR IGNORE INTO channel_locks VALUES (?, ?, ?)").run(channelId, guildId, JSON.stringify(previous)).changes > 0;
  }

  lock(channelId: string): unknown {
    const row = this.#db.prepare("SELECT previous FROM channel_locks WHERE channel_id = ?").get(channelId) as { previous: string } | undefined;
    return row ? JSON.parse(row.previous) : null;
  }

  dropLock(channelId: string): void {
    this.#db.prepare("DELETE FROM channel_locks WHERE channel_id = ?").run(channelId);
  }

  /** For the length of the next automatic timeout. */
  recentCount(guildId: string, targetId: string, kind: ActionKind, staffId: string, sinceMs: number): number {
    const row = this.#db
      .prepare("SELECT COUNT(*) AS n FROM cases WHERE guild_id = ? AND target_id = ? AND kind = ? AND staff_id = ? AND status = 'done' AND created_at > ?")
      .get(guildId, targetId, kind, staffId, this.#now() - sinceMs) as { n: number };
    return row.n;
  }

  caseCounts(guildId: string, sinceMs: number, botId: string): { kind: ActionKind; byBot: number; total: number }[] {
    const rows = this.#db
      .prepare("SELECT kind, COUNT(*) AS total, SUM(staff_id = ?) AS by_bot FROM cases WHERE guild_id = ? AND status = 'done' AND created_at > ? GROUP BY kind ORDER BY total DESC")
      .all(botId, guildId, this.#now() - sinceMs) as Row[];
    return rows.map((r) => ({ kind: r.kind as ActionKind, total: r.total as number, byBot: r.by_bot as number }));
  }

  eraseUser(guildId: string, userId: string): void {
    this.#tx(() => {
      this.#db.prepare("DELETE FROM evidence WHERE guild_id = ?1 AND case_number IN (SELECT number FROM cases WHERE guild_id = ?1 AND target_id = ?2)").run(guildId, userId);
      this.#db.prepare("UPDATE cases SET target_id = NULL, reason = 'Erased', detail = '' WHERE guild_id = ? AND target_id = ?").run(guildId, userId);
      this.#db.prepare("DELETE FROM notes WHERE guild_id = ? AND user_id = ?").run(guildId, userId);
      this.#db.prepare("DELETE FROM cards WHERE guild_id = ?1 AND ?2 IN (json ->> 'authorId', json ->> 'userId')").run(guildId, userId);
      this.#db.prepare("DELETE FROM reports WHERE guild_id = ?1 AND (author_id = ?2 OR reporter_id = ?2)").run(guildId, userId);
    });
  }

  addBackup(guildId: string, kind: BackupKind, note: string, snapshot: Snapshot): number {
    return this.#tx(() => {
      const id = Number(this.#db.prepare("INSERT INTO backups (guild_id, kind, note, created_at, data) VALUES (?, ?, ?, ?, ?)").run(guildId, kind, note, this.#now(), gzipSync(JSON.stringify(snapshot))).lastInsertRowid);
      this.#db.prepare("DELETE FROM backups WHERE guild_id = ?1 AND kind = ?2 AND id NOT IN (SELECT id FROM backups WHERE guild_id = ?1 AND kind = ?2 ORDER BY id DESC LIMIT ?3)").run(guildId, kind, KEEP[kind]);
      return id;
    });
  }

  backups(guildId: string): BackupInfo[] {
    const rows = this.#db.prepare("SELECT id, kind, note, created_at FROM backups WHERE guild_id = ? ORDER BY id DESC").all(guildId) as Row[];
    return rows.map((r) => ({ id: r.id as number, kind: r.kind as BackupKind, note: r.note as string, createdAt: r.created_at as number }));
  }

  /** The newest one when no id is given. Ids of things that were made again since are already swapped in. */
  backup(guildId: string, id?: number): Snapshot | null {
    const row = (id === undefined
      ? this.#db.prepare("SELECT data FROM backups WHERE guild_id = ? ORDER BY id DESC LIMIT 1").get(guildId)
      : this.#db.prepare("SELECT data FROM backups WHERE guild_id = ? AND id = ?").get(guildId, id)) as { data: Uint8Array } | undefined;
    if (!row) return null;
    const map = this.#db.prepare("SELECT old_id, new_id FROM id_map WHERE guild_id = ?").all(guildId) as { old_id: string; new_id: string }[];
    return remapSnapshot(snapshotSchema.parse(JSON.parse(gunzipSync(row.data).toString("utf8"))), new Map(map.map((m) => [m.old_id, m.new_id])));
  }

  deleteBackup(guildId: string, id: number): boolean {
    return this.#db.prepare("DELETE FROM backups WHERE guild_id = ? AND id = ?").run(guildId, id).changes > 0;
  }

  remap(guildId: string, oldId: string, newId: string): void {
    this.#db.prepare("INSERT OR REPLACE INTO id_map VALUES (?, ?, ?)").run(guildId, oldId, newId);
  }

  emojiImage(guildId: string, id: string): Uint8Array | null {
    return (this.#db.prepare("SELECT data FROM emoji_images WHERE guild_id = ? AND id = ?").get(guildId, id) as { data: Uint8Array } | undefined)?.data ?? null;
  }

  saveEmojiImage(guildId: string, id: string, data: Uint8Array): void {
    this.#db.prepare("INSERT OR REPLACE INTO emoji_images VALUES (?, ?, ?)").run(guildId, id, data);
  }

  /** Keeps the first list: a second quarantine would otherwise save "no roles". */
  saveQuarantine(guildId: string, userId: string, roles: string[]): void {
    this.#db.prepare("INSERT OR IGNORE INTO quarantines VALUES (?, ?, ?)").run(guildId, userId, JSON.stringify(roles));
  }

  quarantine(guildId: string, userId: string): string[] | null {
    const row = this.#db.prepare("SELECT roles FROM quarantines WHERE guild_id = ? AND user_id = ?").get(guildId, userId) as { roles: string } | undefined;
    return row ? (JSON.parse(row.roles) as string[]) : null;
  }

  dropQuarantine(guildId: string, userId: string): void {
    this.#db.prepare("DELETE FROM quarantines WHERE guild_id = ? AND user_id = ?").run(guildId, userId);
  }

  saveEvidence(guildId: string, caseNumber: number, data: unknown, days: number): void {
    this.#db.prepare("INSERT OR REPLACE INTO evidence VALUES (?, ?, ?, ?)").run(guildId, caseNumber, JSON.stringify(data), this.#now() + days * DAY_MS);
  }

  evidence<T>(guildId: string, caseNumber: number): T | null {
    const row = this.#db.prepare("SELECT json FROM evidence WHERE guild_id = ? AND case_number = ? AND expires_at > ?").get(guildId, caseNumber, this.#now()) as { json: string } | undefined;
    return row ? (JSON.parse(row.json) as T) : null;
  }

  /** Null when there is already a card for the same thing. */
  addCard(guildId: string, kind: string, key: string, data: unknown): number | null {
    const r = this.#db.prepare("INSERT OR IGNORE INTO cards (guild_id, kind, key, json, status, created_at) VALUES (?, ?, ?, ?, 'open', ?)").run(guildId, kind, key, JSON.stringify(data), this.#now());
    return r.changes ? Number(r.lastInsertRowid) : null;
  }

  card<T>(guildId: string, id: number): Card<T> | null {
    const r = this.#db.prepare("SELECT * FROM cards WHERE guild_id = ? AND id = ?").get(guildId, id) as Row | undefined;
    return r ? { id: r.id as number, guildId, kind: r.kind as string, key: r.key as string, data: JSON.parse(r.json as string) as T, status: r.status as string, closedBy: r.closed_by as string | null } : null;
  }

  /** Only the first press wins. */
  closeCard(guildId: string, id: number, status: string, by: string): boolean {
    return this.#db.prepare("UPDATE cards SET status = ?, closed_by = ? WHERE guild_id = ? AND id = ? AND status = 'open'").run(status, by, guildId, id).changes > 0;
  }

  reopenCard(guildId: string, id: number): void {
    this.#db.prepare("UPDATE cards SET status = 'open', closed_by = NULL WHERE guild_id = ? AND id = ?").run(guildId, id);
  }

  cardCounts(guildId: string, sinceMs: number): { kind: string; status: string; n: number }[] {
    return this.#db.prepare("SELECT kind, status, COUNT(*) AS n FROM cards WHERE guild_id = ? AND created_at > ? GROUP BY kind, status").all(guildId, this.#now() - sinceMs) as { kind: string; status: string; n: number }[];
  }

  /** False when this person already reported this message. */
  addReport(r: { guildId: string; messageId: string; reporterId: string; authorId: string; reason: string }): boolean {
    return this.#db.prepare("INSERT OR IGNORE INTO reports VALUES (?, ?, ?, ?, ?, 'open', ?)").run(r.guildId, r.messageId, r.reporterId, r.authorId, r.reason, this.#now()).changes > 0;
  }

  setReportOutcome(guildId: string, messageId: string, outcome: "upheld" | "dismissed"): void {
    this.#db.prepare("UPDATE reports SET outcome = ? WHERE guild_id = ? AND message_id = ?").run(outcome, guildId, messageId);
  }

  reporterRecord(guildId: string, reporterId: string): { lastHour: number; upheld: number; dismissed: number } {
    const r = this.#db
      .prepare("SELECT SUM(created_at > ?) AS h, SUM(outcome = 'upheld') AS u, SUM(outcome = 'dismissed') AS d FROM reports WHERE guild_id = ? AND reporter_id = ?")
      .get(this.#now() - 3_600_000, guildId, reporterId) as { h: number | null; u: number | null; d: number | null };
    return { lastHour: r.h ?? 0, upheld: r.u ?? 0, dismissed: r.d ?? 0 };
  }

  addRule(guildId: string, rule: unknown, by: string): number {
    return Number(this.#db.prepare("INSERT INTO rules (guild_id, json, created_by, created_at) VALUES (?, ?, ?, ?)").run(guildId, JSON.stringify(rule), by, this.#now()).lastInsertRowid);
  }

  rules(guildId: string): { id: number; json: unknown }[] {
    return (this.#db.prepare("SELECT id, json FROM rules WHERE guild_id = ? ORDER BY id").all(guildId) as { id: number; json: string }[]).map((r) => ({ id: r.id, json: JSON.parse(r.json) as unknown }));
  }

  deleteRule(guildId: string, id: number): boolean {
    return this.#db.prepare("DELETE FROM rules WHERE guild_id = ? AND id = ?").run(guildId, id).changes > 0;
  }

  /** What staff decided about a borderline message, shown to the AI as an example for this server. */
  addExample(guildId: string, text: string, verdict: "breaks the rules" | "is fine"): void {
    this.#db.prepare("INSERT INTO examples (guild_id, text, verdict, created_at) VALUES (?, ?, ?, ?)").run(guildId, text.slice(0, 300), verdict, this.#now());
    this.#db.prepare("DELETE FROM examples WHERE guild_id = ?1 AND id NOT IN (SELECT id FROM examples WHERE guild_id = ?1 ORDER BY id DESC LIMIT 30)").run(guildId);
  }

  examples(guildId: string, limit = 12): { text: string; verdict: string }[] {
    return this.#db.prepare("SELECT text, verdict FROM examples WHERE guild_id = ? ORDER BY id DESC LIMIT ?").all(guildId, limit) as { text: string; verdict: string }[];
  }

  tokensToday(guildId: string): number {
    return (this.#db.prepare("SELECT tokens FROM ai_usage WHERE guild_id = ? AND day = ?").get(guildId, Math.floor(this.#now() / DAY_MS)) as { tokens: number } | undefined)?.tokens ?? 0;
  }

  /** Requests one person made to the bot today. */
  asksToday(guildId: string, userId: string): number {
    return (this.#db.prepare("SELECT count FROM ai_asks WHERE guild_id = ? AND user_id = ? AND day = ?").get(guildId, userId, Math.floor(this.#now() / DAY_MS)) as { count: number } | undefined)?.count ?? 0;
  }

  addAsk(guildId: string, userId: string): void {
    const day = Math.floor(this.#now() / DAY_MS);
    this.#db.prepare("INSERT INTO ai_asks VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET count = count + 1").run(guildId, userId, day);
    this.#db.prepare("DELETE FROM ai_asks WHERE day < ?").run(day - 2);
  }

  addTokens(guildId: string, tokens: number): void {
    this.#db.prepare("INSERT INTO ai_usage VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET tokens = tokens + excluded.tokens").run(guildId, Math.floor(this.#now() / DAY_MS), Math.ceil(tokens));
  }

  saveMenu(messageId: string, guildId: string, channelId: string, menu: unknown): void {
    this.#db.prepare("INSERT OR REPLACE INTO menus VALUES (?, ?, ?, ?)").run(messageId, guildId, channelId, JSON.stringify(menu));
  }

  menu(guildId: string, messageId: string): { channelId: string; json: unknown } | null {
    const r = this.#db.prepare("SELECT channel_id, json FROM menus WHERE guild_id = ? AND message_id = ?").get(guildId, messageId) as { channel_id: string; json: string } | undefined;
    return r ? { channelId: r.channel_id, json: JSON.parse(r.json) as unknown } : null;
  }

  deleteMenu(guildId: string, messageId: string): boolean {
    return this.#db.prepare("DELETE FROM menus WHERE guild_id = ? AND message_id = ?").run(guildId, messageId).changes > 0;
  }

  setTempRole(r: TempRole, dueAt: number): void {
    this.#db.prepare("INSERT OR REPLACE INTO temp_roles VALUES (?, ?, ?, ?)").run(r.guildId, r.userId, r.roleId, dueAt);
  }

  dropTempRole(r: TempRole): void {
    this.#db.prepare("DELETE FROM temp_roles WHERE guild_id = ? AND user_id = ? AND role_id = ?").run(r.guildId, r.userId, r.roleId);
  }

  dueTempRoles(): TempRole[] {
    return (this.#db.prepare("SELECT * FROM temp_roles WHERE due_at <= ? LIMIT 50").all(this.#now()) as Row[]).map((r) => ({ guildId: r.guild_id as string, userId: r.user_id as string, roleId: r.role_id as string }));
  }

  addUndo(guildId: string, staffId: string, steps: unknown): number {
    return Number(this.#db.prepare("INSERT INTO undos (guild_id, staff_id, json, created_at) VALUES (?, ?, ?, ?)").run(guildId, staffId, JSON.stringify(steps), this.#now()).lastInsertRowid);
  }

  /** Hands the steps out once. Null when it was used already or is older than a day. */
  takeUndo(guildId: string, id: number): unknown {
    const r = this.#db.prepare("DELETE FROM undos WHERE guild_id = ? AND id = ? AND created_at > ? RETURNING json").get(guildId, id, this.#now() - DAY_MS) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as unknown) : null;
  }

  /** Removes what has outlived its use. */
  clean(): void {
    this.#db.prepare("DELETE FROM evidence WHERE expires_at <= ?").run(this.#now());
    this.#db.prepare("DELETE FROM undos WHERE created_at <= ?").run(this.#now() - DAY_MS);
    this.#db.prepare("DELETE FROM cards WHERE created_at <= ?").run(this.#now() - 90 * DAY_MS);
    this.#db.prepare("DELETE FROM reports WHERE created_at <= ?").run(this.#now() - 180 * DAY_MS);
  }
}
