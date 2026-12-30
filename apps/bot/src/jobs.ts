import type { ActionKind } from "@ancile/core";
import { EmbedBuilder, type Guild } from "discord.js";
import { alertStaff, BLUE, ensureChannels } from "./alerts.ts";
import { saveBackup } from "./backup.ts";
import { errorText, type Bot } from "./context.ts";
import { banPort, caseTitle } from "./discord.ts";
import { endTempRoles } from "./menus.ts";
import { sweepSecurity } from "./security.ts";
import { askSetup } from "./setup.ts";
import { endDueBans } from "./tempbans.ts";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const BACKUP_EVERY = 12 * HOUR;

/** Keeps invites known (to tell our own from others) and makes the scheduled backup when it is due. */
export async function careFor(bot: Bot, guild: Guild): Promise<void> {
  await ensureChannels(bot, guild);
  await askSetup(bot, guild).catch((e) => console.error(`Setup card in server ${guild.id}:`, errorText(e)));
  await guild.invites.fetch().catch(() => undefined);
  if (guild.features.includes("VANITY_URL")) await guild.fetchVanityData().catch(() => undefined);
  if (!bot.store.settings(guild.id).backups.enabled) return;
  const last = bot.store.backups(guild.id).find((b) => b.kind === "auto");
  if (!last || Date.now() - last.createdAt >= BACKUP_EVERY) await saveBackup(bot, guild, "auto");
}

/** What happened in a week, in words. Null when nothing did. */
export function digest(cases: { kind: ActionKind; byBot: number; total: number }[], cards: { kind: string; status: string; n: number }[]): string | null {
  const count = (kind: string, ...status: string[]) => cards.filter((c) => c.kind === kind && (!status.length || status.includes(c.status))).reduce((n, c) => n + c.n, 0);
  const lines = cases.filter((c) => c.total).map((c) => `${caseTitle(c)}: ${c.total}${c.byBot ? ` (${c.byBot} by me)` : ""}`);
  const cardsAsked = count("review");
  if (cardsAsked) lines.push(`Messages sent to you to decide: ${cardsAsked}. ${count("review", "ok")} were fine, ${count("review", "open")} still wait.`);
  const appeals = count("appeal");
  if (appeals) lines.push(`Appeals: ${appeals}. ${count("appeal", "accepted")} accepted, ${count("appeal", "open")} still wait.`);
  return lines.length ? lines.join("\n") : null;
}

async function sendDigest(bot: Bot, guild: Guild): Promise<void> {
  const text = digest(bot.store.caseCounts(guild.id, WEEK, bot.client.user.id), bot.store.cardCounts(guild.id, WEEK));
  // The card table remembers that this week was done, across restarts.
  if (!text || bot.store.addCard(guild.id, "digest", String(Math.floor(Date.now() / WEEK)), {}) === null) return;
  const s = bot.store.settings(guild.id);
  if (!s.alertChannelId && !s.logChannelId) return; // not worth a DM to the owner
  await alertStaff(bot, guild, { embeds: [new EmbedBuilder().setTitle("The last 7 days").setColor(BLUE).setDescription(text.slice(0, 4000))] });
}

/** Starts everything that runs on a clock. Returns a function that stops it. */
export function startJobs(bot: Bot): () => void {
  const timers = new Set<NodeJS.Timeout>();
  let stopped = false;
  // Waits for one round to finish before planning the next, so rounds never overlap.
  const every = (ms: number, name: string, work: () => Promise<unknown>, first = 0) => {
    const plan = (wait: number) => {
      if (stopped) return;
      const t = setTimeout(async () => {
        timers.delete(t);
        await work().catch((e) => console.error(`${name} failed:`, errorText(e)));
        plan(ms);
      }, wait);
      timers.add(t);
    };
    plan(first);
  };
  const guilds = async (work: (g: Guild) => Promise<unknown>) => {
    for (const g of bot.client.guilds.cache.values()) if (g.available && !stopped) await work(g).catch((e) => console.error(`Server ${g.id}:`, errorText(e)));
  };
  const port = banPort(bot.client, bot.store);
  every(30_000, "Temporary bans", () => endDueBans(bot.store, port));
  every(30_000, "Temporary roles", () => endTempRoles(bot));
  every(60_000, "Memory clean-up", async () => sweepSecurity(bot), 60_000);
  every(HOUR, "Database clean-up", async () => bot.store.clean());
  every(HOUR, "Backups", () => guilds((g) => careFor(bot, g)));
  every(6 * HOUR, "Weekly summary", () => guilds((g) => sendDigest(bot, g)), HOUR);
  if (bot.env.SCAM_LIST === "on") every(24 * HOUR, "Scam list", () => bot.services.scams.refresh());
  return () => {
    stopped = true;
    for (const t of timers) clearTimeout(t);
  };
}
