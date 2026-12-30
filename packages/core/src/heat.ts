import type { Sensitivity } from "./settings.ts";

export interface MessageFacts {
  id: string;
  channelId: string;
  authorId: string;
  content: string;
  /** Names and sizes, so the same picture posted twice looks the same. */
  attachments: string[];
  mentions: number;
  links: number;
  at: number;
}

const WINDOW = 60_000;
const MAX = 100;
const COOLING_PER_SECOND = 5;
const LATE = 10_000;
const FACTOR: Record<Sensitivity, number> = { low: 0.65, normal: 1, high: 1.5 };
/** Same link or file in this many channels within a minute: a hacked account, not a chatty one. */
const HACKED_CHANNELS = 3;

const EMOJI = /<a?:\w+:\d+>|\p{Extended_Pictographic}/gu;
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const print = (m: MessageFacts) => `${squash(m.content)}|${[...m.attachments].sort().join(",")}`;

/** How much one message heats its author up, given what they posted in the last minute. */
export function messageHeat(m: MessageFacts, before: readonly MessageFacts[]): number {
  let h = 9;
  const same = before.filter((b) => print(b) === print(m)).length;
  // "lol" twice is chat. The same sentence or file again and again is not.
  if (m.content.length > 12 || m.attachments.length) h += Math.min(same, 4) * 14;
  h += Math.min(m.mentions, 10) * 8;
  h += Math.min(m.links, 5) * 7;
  h += Math.min(m.attachments.length, 5) * 5;
  const emoji = m.content.match(EMOJI)?.length ?? 0;
  if (emoji > 8) h += Math.min(emoji - 8, 20);
  const lines = m.content.split("\n").length;
  if (lines > 15) h += Math.min(lines - 15, 30);
  const letters = m.content.replace(/<[^>]*>|https?:\S+/g, "").replace(/[^\p{L}]/gu, "");
  if (letters.length > 25 && letters.replace(/[^\p{Lu}]/gu, "").length / letters.length > 0.8) h += 10;
  return h;
}

export interface HeatVerdict {
  /** "hacked" is acted on whoever the author is, staff included. "late" = sent before the timeout took hold: only delete it. */
  trip: null | "spam" | "hacked" | "late";
  /** What they posted in the last minute, to delete. */
  messages: { id: string; channelId: string }[];
}

export class HeatWatch {
  readonly #people = new Map<string, { heat: number; at: number; recent: MessageFacts[] }>();
  /** When someone was stopped, and which of their messages went with that. */
  readonly #stopped = new Map<string, number>();
  readonly #swept = new Map<string, number>();

  /** `calm` = floods are allowed where this was posted. One link in many channels still counts. */
  record(guildId: string, m: MessageFacts, sens: Sensitivity, calm = false): HeatVerdict {
    const key = `${guildId}:${m.authorId}`;
    if (m.at - (this.#stopped.get(key) ?? -Infinity) < LATE) {
      this.#swept.set(m.id, m.at);
      return { trip: "late", messages: [{ id: m.id, channelId: m.channelId }] };
    }
    const p = this.#people.get(key) ?? { heat: 0, at: m.at, recent: [] };
    p.recent = p.recent.filter((r) => m.at - r.at < WINDOW);
    p.heat = Math.max(0, p.heat - ((m.at - p.at) / 1000) * COOLING_PER_SECOND) + (calm ? 0 : messageHeat(m, p.recent) * FACTOR[sens]);
    p.at = m.at;
    p.recent.push(m);
    this.#people.set(key, p);

    const twins = p.recent.filter((r) => (r.links || r.attachments.length) && print(r) === print(m));
    const hacked = new Set(twins.map((r) => r.channelId)).size >= HACKED_CHANNELS;
    if (!hacked && (calm || p.heat < MAX)) return { trip: null, messages: [] };
    this.#people.delete(key);
    return { trip: hacked ? "hacked" : "spam", messages: p.recent.map(({ id, channelId }) => ({ id, channelId })) };
  }

  /** Call this when a trip is acted on. Staff who only talk fast are not stopped, so they are still watched. */
  stop(guildId: string, m: { authorId: string; at: number }, messages: HeatVerdict["messages"]): void {
    this.#stopped.set(`${guildId}:${m.authorId}`, m.at);
    for (const x of messages) this.#swept.set(x.id, m.at);
  }

  /** This message was already dealt with as spam, so nobody needs to look at it. */
  dealtWith(messageId: string): boolean {
    return this.#swept.has(messageId);
  }

  sweep(now: number): void {
    for (const list of [this.#stopped, this.#swept]) for (const [k, at] of list) if (now - at > 5 * WINDOW) list.delete(k);
    for (const [k, p] of this.#people) if (now - p.at > WINDOW) this.#people.delete(k);
  }
}

/** Longer each time within a day. `earlier` = automatic timeouts in the last 24 hours. */
export const spamTimeout = (earlier: number): number => [5, 30, 180, 1440, 10_080][Math.min(earlier, 4)]! * 60_000;
