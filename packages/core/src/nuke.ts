import { PermissionFlagsBits as P } from "discord-api-types/v10";
import type { Sensitivity } from "./settings.ts";

/** Points per act. 100 within a minute trips the alarm, or 250 within an hour for someone doing it slowly. */
export const NUKE_POINTS = {
  channelDelete: 20,
  roleDelete: 20,
  channelCreate: 10,
  roleCreate: 10,
  ban: 10,
  kick: 10,
  webhookCreate: 15,
  webhookDelete: 10,
  emojiDelete: 6,
  vanityChange: 40,
  botAdd: 20,
  /** A role was given dangerous permissions, or a person a dangerous role. */
  dangerousGrant: 35,
  prune: 100,
  /** Everyone was given a dangerous permission: one is enough. */
  everyoneGrant: 100,
} as const;
export type NukeKind = keyof typeof NUKE_POINTS;

export interface NukeEvent {
  kind: NukeKind;
  targetId: string | null;
  at: number;
  /** For permission changes: what it was before. For role grants: the role. */
  before?: string;
}

/** Permissions that let someone wreck a server. */
export const DANGEROUS_BITS =
  P.Administrator | P.ManageGuild | P.ManageRoles | P.ManageChannels | P.ManageWebhooks | P.BanMembers | P.KickMembers | P.MentionEveryone;

export const gainsDanger = (before: bigint, after: bigint) => (after & ~before & DANGEROUS_BITS) !== 0n;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FACTOR: Record<Sensitivity, number> = { low: 2, normal: 1, high: 0.6 };
const TRUST_FACTOR = 3;

/** Counts risky acts per person. Knows nothing about Discord. */
export class NukeWatch {
  readonly #seen = new Map<string, NukeEvent[]>();

  /** The acts that led to the alarm, or null while under the limit. Counting starts over after an alarm. */
  record(guildId: string, userId: string, event: NukeEvent, o: { sensitivity: Sensitivity; trusted: boolean }): NukeEvent[] | null {
    const key = `${guildId}:${userId}`;
    const events = (this.#seen.get(key) ?? []).filter((e) => event.at - e.at < HOUR);
    events.push(event);
    this.#seen.set(key, events);
    const score = (within: number) => events.reduce((n, e) => (event.at - e.at < within ? n + NUKE_POINTS[e.kind] : n), 0);
    const factor = FACTOR[o.sensitivity] * (o.trusted ? TRUST_FACTOR : 1);
    if (score(MINUTE) < 100 * factor && score(HOUR) < 250 * factor) return null;
    this.#seen.delete(key);
    // Older acts only count when the slow limit is what tripped, so a repair doesn't undo honest work from an hour ago.
    return score(MINUTE) >= 100 * factor ? events.filter((e) => event.at - e.at < MINUTE) : events;
  }

  sweep(now: number): void {
    for (const [k, v] of this.#seen) if (!v.some((e) => now - e.at < HOUR)) this.#seen.delete(k);
  }
}
