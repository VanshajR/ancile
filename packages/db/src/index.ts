import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { settingsSchema, type ActionKind, type Settings } from "@ancile/core";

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
];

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

  saveSettings(guildId: string, change: Partial<Settings>): Settings {
    const next = settingsSchema.parse({ ...this.settings(guildId), ...change });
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
}
