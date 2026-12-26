import type { Sensitivity } from "./settings.ts";

export interface Join {
  userId: string;
  name: string;
  hasAvatar: boolean;
  createdAt: number;
  at: number;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const WINDOW = MINUTE;
const RAID_LASTS = 10 * MINUTE;
const NEEDED: Record<Sensitivity, number> = { low: 12, normal: 7, high: 4 };
/** From here on a join counts as suspicious. */
export const SUSPICIOUS = 50;

const stem = (name: string) => name.toLowerCase().replace(/[^\p{L}]/gu, "").slice(0, 6);

/** 0 = ordinary. Built so that no single sign reaches SUSPICIOUS by itself. */
export function suspicion(j: Join, recent: readonly Join[]): number {
  const age = j.at - j.createdAt;
  const others = recent.filter((r) => r.userId !== j.userId);
  const s = stem(j.name);
  let n = 0;
  if (age < DAY) n += 40;
  else if (age < 7 * DAY) n += 30;
  else if (age < 30 * DAY) n += 15;
  if (!j.hasAvatar) n += 20;
  if (s.length >= 4 && others.some((r) => stem(r.name) === s)) n += 30;
  if (others.filter((r) => Math.abs(r.createdAt - j.createdAt) < 6 * 3_600_000).length >= 2) n += 25;
  return n;
}

export interface JoinVerdict {
  /** The raid began with this join. */
  started: boolean;
  /** Members to act on now: everyone suspicious in the window when it starts, then each new one. */
  act: string[];
}

export class RaidWatch {
  readonly #joins = new Map<string, Join[]>();
  readonly #until = new Map<string, number>();

  active(guildId: string, now: number): boolean {
    return (this.#until.get(guildId) ?? 0) > now;
  }

  end(guildId: string): void {
    this.#until.delete(guildId);
    this.#joins.delete(guildId);
  }

  record(guildId: string, j: Join, sens: Sensitivity): JoinVerdict {
    const joins = (this.#joins.get(guildId) ?? []).filter((r) => j.at - r.at < WINDOW);
    joins.push(j);
    this.#joins.set(guildId, joins);
    const active = this.active(guildId, j.at);
    const bad = joins.filter((r) => suspicion(r, joins) >= SUSPICIOUS);
    if (!active && bad.length < NEEDED[sens]) return { started: false, act: [] };
    const now = bad.some((r) => r.userId === j.userId);
    if (now || !active) this.#until.set(guildId, j.at + RAID_LASTS);
    return { started: !active, act: active ? (now ? [j.userId] : []) : bad.map((r) => r.userId) };
  }

  sweep(now: number): void {
    for (const [g, joins] of this.#joins) if (!joins.some((j) => now - j.at < WINDOW)) this.#joins.delete(g);
    for (const [g, until] of this.#until) if (until <= now) this.#until.delete(g);
  }
}
