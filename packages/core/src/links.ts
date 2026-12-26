import { domainToUnicode } from "node:url";
import { fold, unleet } from "./words.ts";

export interface Link {
  url: string;
  host: string;
}

const RAW = /\bhttps?:\/\/[^\s<>"'`]+|\bwww\.[^\s<>"'`]+/gi;
const INVITE = /\b(?:discord(?:app)?\.com\/invite|discord\.gg(?:\/invite)?|dsc\.gg|discord\.me|invite\.gg)\/([\w-]{2,64})/gi;

/** Every web link in a message, once. */
export function findLinks(content: string): Link[] {
  const out = new Map<string, Link>();
  for (const [raw] of content.matchAll(RAW)) {
    // A closing bracket belongs to the link only when it opened inside it.
    let text = raw.replace(/[.,;:!?*_~|]+$/, "");
    while (text.endsWith(")") && text.split(")").length > text.split("(").length) text = text.slice(0, -1);
    text = text.replace(/[\]}]+$/, "");
    try {
      const u = new URL(/^https?:/i.test(text) ? text : `https://${text}`);
      out.set(u.href, { url: u.href, host: u.hostname.replace(/\.$/, "").toLowerCase() });
    } catch {
      // Not a real link; Discord doesn't make it clickable either.
    }
  }
  return [...out.values()];
}

export const findInvites = (content: string): string[] => [...new Set([...fold(content).replace(/\s*(?:\(dot\)|\[dot\]| dot )\s*/g, ".").matchAll(INVITE)].map((m) => m[1]!))];

export const onDomain = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/** Turns what staff typed into a plain domain, or null. */
export function cleanDomain(text: string): string | null {
  try {
    const host = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text.trim()}`).hostname.toLowerCase().replace(/^\*?\.?(?:www\.)?/, "");
    return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** Big sites where a link by itself says nothing. Their own shorteners and file hosts are left out on purpose. */
const KNOWN = [
  "discord.com", "discord.gg", "discordapp.com", "discordapp.net", "discord.gift", "discord.new", "discord.media", "discordstatus.com", "youtube.com", "youtu.be", "twitch.tv", "twitter.com", "x.com", "reddit.com", "redd.it",
  "instagram.com", "tiktok.com", "facebook.com", "spotify.com", "soundcloud.com", "wikipedia.org", "github.com", "gitlab.com", "stackoverflow.com", "tenor.com", "giphy.com", "imgur.com",
  "steamcommunity.com", "steampowered.com", "roblox.com", "epicgames.com", "minecraft.net", "nintendo.com", "playstation.com", "xbox.com", "anilist.co", "myanimelist.net", "crunchyroll.com", "netflix.com",
  "google.com", "microsoft.com", "apple.com", "amazon.com", "imdb.com", "npmjs.com", "mozilla.org", "bbc.co.uk", "bbc.com", "nytimes.com", "paypal.com",
];
/** Anyone can put a page here, so the big name proves nothing. */
const HOSTED = ["sites.google.com", "docs.google.com", "drive.google.com", "forms.google.com", "storage.googleapis.com"];
export const isKnown = (host: string): boolean => KNOWN.some((d) => onDomain(host, d)) && !HOSTED.some((d) => onDomain(host, d));

/** A link here is a picture, so the picture is looked at. */
export const isPicturePage = (host: string): boolean => ["tenor.com", "giphy.com", "imgur.com", "gyazo.com", "klipy.com"].some((d) => onDomain(host, d));

const BRANDS: { name: string; own: string[]; near: boolean }[] = [
  { name: "discord", own: ["discord.com", "discord.gg", "discord.gift", "discordapp.com", "discordapp.net", "discord.new", "discord.media", "discordstatus.com"], near: true },
  { name: "discordapp", own: ["discordapp.com", "discordapp.net"], near: true },
  { name: "steamcommunity", own: ["steamcommunity.com"], near: true },
  { name: "steampowered", own: ["steampowered.com"], near: true },
  { name: "epicgames", own: ["epicgames.com"], near: true },
  { name: "roblox", own: ["roblox.com"], near: false },
  { name: "paypal", own: ["paypal.com"], near: false },
  { name: "metamask", own: ["metamask.io"], near: false },
];
/** Real words and sites one letter away from a brand. */
const NOT_FAKE = new Set(["discard", "discards", "discords", "discordo"]);
const LURE = /nitro|gift|free|airdrop|claim|promo|bonus|giveaway|reward|login|verify|trade/;

function near(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return a === b;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const swap = a.length === b.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  return swap || a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

/** The brand this address pretends to be, or null. A brand name alone is not proof: plenty of fan sites have one. */
export function fakeBrand(host: string): string | null {
  if (BRANDS.some((b) => b.own.some((d) => onDomain(host, d)))) return null;
  const labels = domainToUnicode(host).split(".").slice(0, -1);
  const lure = LURE.test(host);
  for (const token of labels.flatMap((l) => l.split("-"))) {
    if (NOT_FAKE.has(token)) continue;
    const plain = unleet(fold(token)).replace(/rn/g, "m").replace(/vv/g, "w");
    for (const b of BRANDS) {
      if (token === b.name) {
        if (lure) return b.name;
        continue;
      }
      // "disc0rd", or Cyrillic letters: reads as the brand but isn't spelled like it.
      if (plain === b.name || plain.replaceAll("l", "i") === b.name) return b.name;
      if (b.near && near(plain, b.name)) return b.name;
      if (lure && plain.includes(b.name)) return b.name;
    }
  }
  return null;
}

const PERSONAL_KEY = /^(?:token|code|key|auth|sig|signature|otp|ticket|confirmation|session|jwt|access_token|reset|magic)$/i;
const PERSONAL_PATH = /unsubscribe|reset-?password|password-?reset|confirm-?email|email-?confirm|magic-?link|activate-?account/i;

/** Opening such a link could use it up or trigger something for the person it was made for. */
export function looksPersonal(url: string): boolean {
  const u = new URL(url);
  return PERSONAL_PATH.test(u.pathname) || [...u.searchParams].some(([k, v]) => PERSONAL_KEY.test(k) && v.length >= 16);
}
