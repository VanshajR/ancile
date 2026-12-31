import { createHash } from "node:crypto";
import { anthropic, moderationFlags, NoAnswer, openAiCompatible, withBackup, type Provider } from "@ancile/ai";
import type { Store } from "@ancile/db";
import type { FileReport } from "../../inspector/src/file.ts";
import type { LinkReport } from "../../inspector/src/link.ts";
import { errorText } from "./context.ts";
import type { Env } from "./env.ts";

const HOUR = 3_600_000;

/** Remembers answers for a while, so a link posted fifty times is opened once. Also shares one that is still under way. */
export class Cache<T> {
  readonly #items = new Map<string, { until: number; value: Promise<T> }>();
  readonly #max: number;
  readonly #ms: number;
  constructor(max: number, ms: number) {
    this.#max = max;
    this.#ms = ms;
  }
  get(key: string, make: () => Promise<T>): Promise<T> {
    const have = this.#items.get(key);
    if (have && have.until > Date.now()) return have.value;
    const value = make();
    this.#items.set(key, { until: Date.now() + this.#ms, value });
    value.catch(() => this.#items.delete(key));
    if (this.#items.size > this.#max) this.#items.delete(this.#items.keys().next().value!);
    return value;
  }
}

/** Phishing domains as sorted 64-bit fingerprints: a million of them fit in 8 MB. */
export class ScamList {
  #prints = new BigUint64Array();
  readonly #base = "https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE/";

  static print(host: string): bigint {
    return createHash("sha256").update(host.replace(/^www\./, "")).digest().readBigUInt64LE();
  }

  fill(hosts: Iterable<string>): void {
    const all: bigint[] = [];
    for (const h of hosts) {
      const host = h.trim().toLowerCase();
      if (host && !host.startsWith("#")) all.push(ScamList.print(host));
    }
    this.#prints = BigUint64Array.from(all).sort();
  }

  get size(): number {
    return this.#prints.length;
  }

  has(host: string): boolean {
    const want = ScamList.print(host);
    let lo = 0;
    let hi = this.#prints.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = this.#prints[mid]!;
      if (v === want) return true;
      if (v < want) lo = mid + 1;
      else hi = mid - 1;
    }
    return false;
  }

  /** Keeps the old list when a download fails. */
  async refresh(): Promise<void> {
    const read = async (name: string) => {
      const res = await fetch(this.#base + name, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`${name}: ${res.status}`);
      return res.text();
    };
    try {
      const parts = (await read("phishing-domains-ACTIVE.manifest.txt")).match(/phishing-domains-ACTIVE\d+\.txt/g) ?? [];
      const hosts = (await Promise.all([...new Set(parts)].map(read))).flatMap((t) => t.split("\n"));
      if (hosts.length < 1000) throw new Error("the list looks empty");
      this.fill(hosts);
      console.log(`Scam list: ${this.size} sites.`);
    } catch (e) {
      console.error("Couldn't refresh the scam list:", errorText(e));
    }
  }
}

/** Where questions go, for people to read: the company or the address. */
export function aiPlaces(env: Env): { judge: string; operator: string } {
  const place = (kind: Env["AI_PROVIDER"], url?: string) => (url ? new URL(url).host : kind === "anthropic" ? "Anthropic" : "OpenAI");
  const first = place(env.AI_PROVIDER, env.AI_BASE_URL);
  const backup = env.AI_BACKUP_PROVIDER && env.AI_BACKUP_MODEL ? place(env.AI_BACKUP_PROVIDER, env.AI_BACKUP_BASE_URL) : first;
  const own = env.AI_OPERATOR_PROVIDER || env.AI_OPERATOR_BASE_URL;
  return { judge: backup === first ? first : `${first}, or ${backup} when that is busy`, operator: own ? place(env.AI_OPERATOR_PROVIDER ?? env.AI_PROVIDER, env.AI_OPERATOR_BASE_URL ?? env.AI_BASE_URL) : first };
}

export class Services {
  readonly scams = new ScamList();
  readonly judge: Provider | null;
  readonly operator: Provider | null;
  readonly inspects: boolean;
  readonly #env: Env;
  readonly #store: Store;
  readonly #links = new Cache<LinkReport>(2000, HOUR);
  readonly #files = new Cache<FileReport>(500, HOUR);

  constructor(env: Env, store: Store, providers?: { judge: Provider | null; operator: Provider | null }) {
    this.#env = env;
    this.#store = store;
    this.inspects = Boolean(env.INSPECTOR_URL && env.INSPECTOR_SECRET);
    const make = (model: string | undefined, kind = env.AI_PROVIDER, apiKey = env.AI_API_KEY, baseUrl = env.AI_BASE_URL): Provider | null => {
      if (!kind || !model) return null;
      const o = { model, apiKey, vision: env.AI_VISION === "true", ...(baseUrl && { baseUrl }) };
      return kind === "anthropic" ? anthropic(o) : openAiCompatible(o);
    };
    const first = make(env.AI_MODEL);
    // Its own address and key only: the first service's key is never sent to the backup.
    const backup = env.AI_BACKUP_PROVIDER ? make(env.AI_BACKUP_MODEL, env.AI_BACKUP_PROVIDER, env.AI_BACKUP_API_KEY, env.AI_BACKUP_BASE_URL ?? "") : null;
    this.judge = providers ? providers.judge : first && backup ? withBackup(first, backup) : first;
    // A separate service for the operator only when one is named; its address and key then belong to it alone.
    const own = Boolean(env.AI_OPERATOR_PROVIDER || env.AI_OPERATOR_BASE_URL);
    this.operator = providers
      ? providers.operator
      : own
        ? make(env.AI_OPERATOR_MODEL ?? env.AI_MODEL, env.AI_OPERATOR_PROVIDER ?? env.AI_PROVIDER, env.AI_OPERATOR_API_KEY ?? "", env.AI_OPERATOR_BASE_URL)
        : make(env.AI_OPERATOR_MODEL ?? env.AI_MODEL);
  }

  async #inspect<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(new URL(path, this.#env.INSPECTOR_URL), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.#env.INSPECTOR_SECRET}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`the inspector answered ${res.status}`);
    return (await res.json()) as T;
  }

  /** Null when the inspector is off or failed: "unknown", never "safe". */
  async link(url: string): Promise<LinkReport | null> {
    if (!this.inspects) return null;
    return this.#links.get(url, () => this.#inspect<LinkReport>("/link", { url })).catch((e) => (console.error("Link check failed:", errorText(e)), null));
  }

  async file(id: string, url: string, name: string): Promise<FileReport | null> {
    if (!this.inspects) return null;
    return this.#files.get(id, () => this.#inspect<FileReport>("/file", { url, name })).catch((e) => (console.error("File check failed:", errorText(e)), null));
  }

  async flags(text: string, images: string[]): Promise<string[]> {
    const key = this.#env.OPENAI_MODERATION_KEY;
    if (!key) return [];
    return moderationFlags(key, text, images).catch((e) => (console.error("Moderation check failed:", errorText(e)), []));
  }

  hasBudget(guildId: string): boolean {
    return this.#store.tokensToday(guildId) < this.#store.settings(guildId).ai.dailyTokens;
  }

  /** Runs an AI question on a server's budget. Null when there is no answer, for whatever reason: then people decide. */
  async ask<T>(guildId: string, work: () => Promise<{ tokens: number } & T>, failed?: (e: unknown) => void): Promise<T | null> {
    if (!this.hasBudget(guildId)) return null;
    try {
      const r = await work();
      this.#store.addTokens(guildId, r.tokens);
      return r;
    } catch (e) {
      if (e instanceof NoAnswer) this.#store.addTokens(guildId, e.tokens);
      failed?.(e);
      console.error("AI gave no answer:", errorText(e));
      return null;
    }
  }
}
