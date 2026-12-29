import type { HeatWatch, NukeWatch, RaidWatch } from "@ancile/core";
import type { Store } from "@ancile/db";
import type { Client } from "discord.js";
import type { Env } from "./env.ts";
import type { Services } from "./services.ts";

/** Everything a feature may need, made once at the start. */
export interface Bot {
  client: Client<true>;
  store: Store;
  env: Env;
  nuke: NukeWatch;
  raid: RaidWatch;
  heat: HeatWatch;
  services: Services;
}

/** Thrown for a mistake the person can fix. Its message is shown to them. */
export class UserError extends Error {}

const queues = new Map<string, Promise<unknown>>();

/** Runs work for one key strictly one after another, so two repairs of one server can't mix. */
export function inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  const settled = next.catch(() => undefined).finally(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  queues.set(key, settled);
  return next;
}

/** Bots are left alone, except the one that plays a member on the test server. */
export const isPerson = (env: Env, guildId: string, u: { id: string; bot: boolean }): boolean => !u.bot || (env.TEST_MEMBER_ID === u.id && env.GUILD_ID === guildId);

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
