import type { Case, Store } from "@ancile/db";
import { auditPrefix } from "./actions.ts";

export interface BanPort {
  /** The reason of the current ban, or null when the person isn't banned. */
  banReason(guildId: string, userId: string): Promise<string | null>;
  unban(guildId: string, userId: string, reason: string): Promise<void>;
  refused(e: unknown): boolean;
  log(c: Case): Promise<unknown>;
  botId: string;
}

const RETRY_MS = 5 * 60_000;

/** Ends temporary bans that are due. A ban made by hand since then is not ours to lift. */
export async function endDueBans(store: Store, port: BanPort): Promise<void> {
  for (const b of store.dueTempBans()) {
    try {
      const reason = await port.banReason(b.guildId, b.userId);
      if (!reason?.startsWith(auditPrefix(b.caseNumber))) {
        store.dropTempBan(b.guildId, b.userId);
        continue;
      }
      const text = `The ban from case #${b.caseNumber} ran out`;
      const c = store.openCase({ guildId: b.guildId, kind: "unban", targetId: b.userId, channelId: null, staffId: port.botId, reason: text, detail: "" });
      try {
        await port.unban(b.guildId, b.userId, `${auditPrefix(c.number)}${text}`);
      } catch (e) {
        if (port.refused(e)) store.failCase(b.guildId, c.number);
        throw e;
      }
      store.finishBan(c, null);
      await port.log(store.case(b.guildId, c.number)!).catch(() => undefined);
    } catch (e) {
      store.postponeTempBan(b, RETRY_MS);
      console.error(`Couldn't end the ban from case #${b.caseNumber} in server ${b.guildId}, trying again in 5 minutes:`, e instanceof Error ? e.message : e);
    }
  }
}
