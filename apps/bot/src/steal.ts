import type { Step } from "@ancile/ai";
import { escapeMarkdown, StickerFormatType, type Message } from "discord.js";
import { z } from "zod";
import { errorText } from "./context.ts";
import { noteAct } from "./security.ts";
import { action, audit, botLacks, lacks, type Action } from "./steps.ts";

// Copying emoji and stickers from other servers. Only pictures from Discord's own emoji address are fetched, by id, never a link someone wrote.

export interface Found { id: string; name: string; animated: boolean }

export interface FoundSticker { id: string; name: string; gif: boolean }
export interface Loot { emoji: Found[]; stickers: FoundSticker[] }

const MAX = 10;
/** Discord's limit for an emoji. */
const MAX_BYTES = 256 * 1024;
const MAX_STICKER = 512 * 1024;

/** The custom emoji in a text, each once. */
export function emojiIn(text: string): Found[] {
  const found = new Map<string, Found>();
  for (const [, a, name, id] of text.matchAll(/<(a?):(\w{2,32}):(\d{15,20})>/g)) found.set(id!, { id: id!, name: name!, animated: a === "a" });
  return [...found.values()].slice(0, MAX);
}
/** What is in the message or in one it forwards, or else what people reacted with. */
export function lootOf(m: Message<true>): Loot {
  const all = [m, ...(m.messageSnapshots?.values() ?? [])];
  const emoji = emojiIn(all.map((x) => x.content).join(" "));
  // Discord's own moving stickers (Lottie) can't be uploaded by servers.
  const stickers = all.flatMap((x) => [...(x.stickers?.values() ?? [])]).filter((x) => x.format !== StickerFormatType.Lottie).map((x) => ({ id: x.id, name: x.name, gif: x.format === StickerFormatType.GIF }));
  return { emoji: emoji.length || stickers.length ? emoji : reactionsOf(m), stickers };
}
const reactionsOf = (m: Message<true>): Found[] =>
  [...(m.reactions?.cache.values() ?? [])].filter((r) => r.emoji.id && r.emoji.name).map((r) => ({ id: r.emoji.id!, name: r.emoji.name!, animated: Boolean(r.emoji.animated) })).slice(0, MAX);

/** One step for each kind. "steal that sticker" leaves emoji alone, and the other way round, if there are both. */
export function stealSteps(l: Loot, o: { name?: string; only?: "emoji" | "sticker" }): Step[] {
  const both = l.emoji.length > 0 && l.stickers.length > 0;
  const emoji = both && o.only === "sticker" ? [] : l.emoji;
  const stickers = both && o.only === "emoji" ? [] : l.stickers;
  const one = emoji.length + stickers.length === 1 && o.name ? { name: o.name } : {};
  return [
    ...(emoji.length ? [{ name: "steal_emoji", args: { emoji: emoji.map((e) => ({ ...e, ...one })) } }] : []),
    ...(stickers.length ? [{ name: "steal_sticker", args: { stickers: stickers.map((x) => ({ ...x, ...one })) } }] : []),
  ];
}

/** "steal that emoji", "steal this as pog". Null when it is about anything else, so the AI reads it. */
export function wantsSteal(request: string): { name?: string; only?: "emoji" | "sticker" } | null {
  const m = /^(?:(?:please|pls|can you|could you)\s+)?(?:steal|yoink)(?:\s+(?:that|this|the|those|these|it|them|all|custom|and|emojis?|emotes?|stickers?|<a?:\w+:\d+>))*(?:\s+(?:as|and (?:call|name) it|called|named)\s+:?(\w{2,32}):?)?(?:\s+(?:please|pls))?[\s.!?]*$/i.exec(request.trim());
  if (!m) return null;
  const said = (word: RegExp) => word.test(request.replace(/<a?:\w+:\d+>/g, "").replace(/\s(?:as|call it|name it|called|named)\s.*$/i, ""));
  const [e, s] = [said(/\bemo(?:ji|te)s?\b/i), said(/\bstickers?\b/i)];
  return { ...(m[1] && { name: m[1] }), ...(e !== s && { only: e ? "emoji" as const : "sticker" as const }) };
}

async function stickerFile(x: { id: string; gif: boolean }): Promise<{ attachment: Buffer; name: string }> {
  const end = x.gif ? "gif" : "png";
  const res = await fetch(`https://media.discordapp.net/stickers/${x.id}.${end}`, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) {
    await res.body?.cancel();
    throw new Error("Discord doesn't have it any more");
  }
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_STICKER) throw new Error("it is too big for a sticker");
  return { attachment: data, name: `sticker.${end}` };
}

async function picture(e: { id: string; animated: boolean }): Promise<Buffer> {
  // Some old animated ones are too big as a GIF but fit as WebP.
  const kinds = e.animated ? ["gif", "webp?animated=true&size=128", "webp?animated=true&size=64"] : ["png?size=128", "webp?size=128"];
  let big = false;
  for (const kind of kinds) {
    const res = await fetch(`https://cdn.discordapp.com/emojis/${e.id}.${kind}`, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) {
      await res.body?.cancel();
      continue;
    }
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length <= MAX_BYTES) return data;
    big = true;
  }
  throw new Error(big ? "it is too big for an emoji" : "Discord doesn't have it any more");
}

export const STEAL: Record<string, Action> = {
  steal_emoji: action({
    about: 'Copy custom emoji from other servers to this one. They look like <:name:id> or <a:name:id> (animated) in messages.',
    args: z.object({ emoji: z.array(z.object({ id: z.string().regex(/^\d{15,20}$/).meta({ title: "id" }), name: z.string().regex(/^\w{2,32}$/), animated: z.boolean().default(false) })).min(1).max(MAX) }),
    grave: false,
    size: (a) => a.emoji.length,
    refuse: (r, a) => lacks(r, "CreateGuildExpressions") ?? botLacks(r, "CreateGuildExpressions") ?? (a.emoji.every((e) => r.guild.emojis.cache.has(e.id)) ? "That emoji is from this server already." : null),
    describe: (a) => `**Copy emoji** to this server: ${a.emoji.map((e) => `:${e.name}:`).join(" ")}`,
    async run(r, a) {
      const ok: { id: string; text: string }[] = [];
      const no: string[] = [];
      for (const e of a.emoji) {
        if (r.guild.emojis.cache.has(e.id)) continue;
        try {
          const made = await r.guild.emojis.create({ attachment: await picture(e), name: e.name, reason: audit(r) });
          ok.push({ id: made.id, text: `${made.toString()} \`:${e.name}:\`` });
        } catch (x) {
          no.push(`:${e.name}: ${errorText(x)}`);
        }
      }
      return {
        done: [ok.length ? `Added ${ok.map((x) => x.text).join(" ")}` : "", no.length ? `Not added: ${no.join("; ")}` : ""].filter(Boolean).join("\n"),
        undo: ok.map((x) => ({ name: "emoji", args: { emoji: x.id, delete: true } })),
      };
    },
  }),
  steal_sticker: action({
    about: "Copy stickers from other servers to this one, by the ids shown with a message.",
    args: z.object({ stickers: z.array(z.object({ id: z.string().regex(/^\d{15,20}$/).meta({ title: "id" }), name: z.string().min(2).max(30), gif: z.boolean().default(false) })).min(1).max(5) }),
    grave: false,
    size: (a) => a.stickers.length,
    refuse: (r, a) => lacks(r, "CreateGuildExpressions") ?? botLacks(r, "CreateGuildExpressions") ?? (a.stickers.every((x) => r.guild.stickers.cache.has(x.id)) ? "That sticker is from this server already." : null),
    describe: (a) => `**Copy sticker(s)** to this server: ${a.stickers.map((x) => escapeMarkdown(x.name)).join(", ")}`,
    async run(r, a) {
      const ok: { id: string; name: string }[] = [];
      const no: string[] = [];
      for (const x of a.stickers) {
        if (r.guild.stickers.cache.has(x.id)) continue;
        try {
          // Discord wants a standard emoji that goes with it, for its suggestions.
          const made = await r.guild.stickers.create({ file: await stickerFile(x), name: x.name, tags: "\u2b50", reason: audit(r) });
          ok.push({ id: made.id, name: x.name });
        } catch (e) {
          no.push(`${escapeMarkdown(x.name)}: ${errorText(e)}`);
        }
      }
      return {
        done: [ok.length ? `Added the sticker(s) ${ok.map((x) => escapeMarkdown(x.name)).join(", ")}` : "", no.length ? `Not added: ${no.join("; ")}` : ""].filter(Boolean).join("\n"),
        undo: ok.map((x) => ({ name: "sticker", args: { sticker: x.id, delete: true } })),
      };
    },
  }),
  sticker: action({
    about: "Rename one of the server's stickers, or delete it. Ids come from the stickers look-up.",
    args: z.object({ sticker: z.string().regex(/^\d{5,20}$/).meta({ title: "id" }), name: z.string().min(2).max(30).optional(), delete: z.boolean().default(false) }),
    grave: (a) => a.delete,
    refuse: (r, a) => lacks(r, "ManageGuildExpressions") ?? botLacks(r, "ManageGuildExpressions") ?? (!r.guild.stickers.cache.has(a.sticker) ? "I can't find that sticker." : a.delete || a.name ? null : "Say the new name."),
    describe: (a, g) => `**${a.delete ? "Delete" : "Rename"} the sticker** ${escapeMarkdown(g.stickers.cache.get(a.sticker)?.name ?? "?")}${a.delete ? ". This can't be undone." : ` to ${escapeMarkdown(a.name ?? "")}`}`,
    async run(r, a) {
      const x = r.guild.stickers.cache.get(a.sticker)!;
      const old = x.name;
      if (a.delete) {
        await x.delete(audit(r));
        noteAct(r.bot, r.guild, r.staff.id, "emojiDelete", x.id);
        return { done: `Deleted the sticker ${escapeMarkdown(old)}.` };
      }
      await x.edit({ name: a.name!, reason: audit(r) });
      return { done: `The sticker ${escapeMarkdown(old)} is now ${escapeMarkdown(a.name!)}.`, undo: [{ name: "sticker", args: { sticker: x.id, name: old } }] };
    },
  }),
};
