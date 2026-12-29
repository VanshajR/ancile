import { looksPersonal } from "@ancile/core";
import { openPage } from "./browser.ts";
import { inspectFile, realType, type FileReport } from "./file.ts";
import { Blocked, get, type GetOptions } from "./net.ts";

export interface LinkReport {
  /** Every address on the way, the first one included. */
  hops: string[];
  /** ok = the end was reached. Anything else means unknown, never "safe". */
  end: "ok" | "unreachable" | "blocked" | "too many hops" | "personal link, not opened";
  status: number;
  title: string;
  text: string;
  /** Asks for a password. */
  login: boolean;
  /** Leads on by script, and where to is unknown. */
  scripted: boolean;
  /** A download, or the picture behind a GIF page. */
  file: FileReport | null;
  /** Days since the domain was registered. Null when unknown. */
  domainAgeDays: number | null;
}

const MAX_HOPS = 10;
/** Pages that exist to show one picture. The picture is what matters. */
const PICTURE_PAGES = /(?:^|\.)(?:tenor\.com|giphy\.com|imgur\.com|gyazo\.com|klipy\.com)$/;
const PAGE_BYTES = 1024 * 1024;
const FILE_BYTES = 25 * 1024 * 1024;

const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " })[e] ?? e);

const ATTRIBUTE = /(?<![a-z:-])([a-z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const attributes = (tag: string): Record<string, string> => Object.fromEntries([...tag.slice(0, 3000).matchAll(ATTRIBUTE)].map((m) => [m[1]!.toLowerCase(), decode(m[2] ?? m[3] ?? m[4] ?? "")]));
const HIDDEN = new Set(["script", "style", "noscript", "svg"]);
const MAX_TAGS = 300;

/** Goes through the page once. Strangers write these pages, and patterns over the whole of it can be made to take minutes. */
export function readPage(html: string): { title: string; text: string; login: boolean; scripted: boolean; next: string | null; picture: string | null } {
  // Only A to Z, so that positions stay the same.
  const low = html.replace(/[A-Z]+/g, (x) => x.toLowerCase());
  const out = { title: "", text: "", login: false, scripted: false, next: null as string | null, picture: null as string | null };
  let raw = "";
  let looked = 0;
  let pos = 0;
  while (pos < html.length) {
    const open = low.indexOf("<", pos);
    const until = open < 0 ? html.length : open;
    if (raw.length < 10_000) raw += html.slice(pos, Math.min(until, pos + 10_000));
    if (open < 0) break;
    const name = /^<\/?([a-z][a-z0-9]{0,20})/.exec(low.slice(open, open + 24))?.[1];
    const comment = low.startsWith("<!--", open);
    if (!name && !comment && low[open + 1] !== "!") {
      raw += "<";
      pos = open + 1;
      continue;
    }
    const end = low.indexOf(comment ? "-->" : ">", open);
    if (end < 0) break;
    pos = end + (comment ? 3 : 1);
    if (raw.length < 10_000) raw += " ";
    if (!name || low[open + 1] === "/") continue;
    if (HIDDEN.has(name)) {
      const close = low.indexOf(`</${name}`, pos);
      if (close < 0) break;
      pos = close;
    } else if (name === "title" && !out.title) out.title = decode(html.slice(pos, pos + 300).split("<")[0]!).trim();
    else if ((name === "meta" || name === "input") && looked++ < MAX_TAGS) {
      const a = attributes(html.slice(open + name.length + 1, end));
      if (name === "input") out.login ||= a.type?.toLowerCase() === "password";
      else if (a["http-equiv"]?.toLowerCase() === "refresh") out.next ??= /url\s*=\s*['"]?([^'">\s]+)/i.exec(a.content?.slice(0, 2000) ?? "")?.[1] ?? null;
      else if (["og:image", "twitter:image"].includes((a.property ?? a.name ?? "").toLowerCase())) out.picture ??= a.content || null;
    }
  }
  out.text = decode(raw).replace(/\s+/g, " ").trim().slice(0, 2000);
  // Only pages that show next to nothing and jump: ordinary sites use these words in their code all the time.
  out.scripted = out.text.length < 200 && /(?:window|document|top|self)\.location|location\.(?:href|replace|assign)/.test(html);
  return out;
}

let registries: { until: number; map: Promise<Map<string, string>> } | undefined;

/** Which registry answers for which ending, from IANA's official list. */
function registryList(): Promise<Map<string, string>> {
  if (registries && registries.until > Date.now()) return registries.map;
  const map = fetch("https://data.iana.org/rdap/dns.json", { signal: AbortSignal.timeout(8000) }).then(async (r) => {
    const { services } = (await r.json()) as { services: [string[], string[]][] };
    return new Map(services.flatMap(([endings, urls]) => endings.map((e) => [e, urls.find((u) => u.startsWith("https:")) ?? ""] as [string, string])));
  });
  registries = { until: Date.now() + 86_400_000, map };
  map.catch(() => (registries = undefined));
  return map;
}

/** Days since the domain was registered. Null when the registry doesn't say: some country endings never do. */
export async function domainAge(host: string): Promise<number | null> {
  const labels = host.split(".");
  try {
    const base = (await registryList()).get(labels.at(-1)!);
    if (!base) return null;
    // "example.com", then "example.co.uk".
    for (const n of [2, 3]) {
      if (labels.length < n) break;
      const res = await fetch(new URL(`domain/${encodeURIComponent(labels.slice(-n).join("."))}`, base), { headers: { accept: "application/rdap+json" }, signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      const events = ((await res.json()) as { events?: { eventAction: string; eventDate: string }[] }).events ?? [];
      const born = Date.parse(events.find((e) => e.eventAction === "registration")?.eventDate ?? "");
      if (Number.isFinite(born)) return Math.floor((Date.now() - born) / 86_400_000);
    }
  } catch {
    // No answer is "unknown", never "old enough".
  }
  return null;
}

/** `browser` is the path of Obscura, for pages that jump or draw a login by script. Without it no script ever runs. */
export async function inspectLink(start: string, o: Partial<GetOptions> & { age?: boolean; browser?: string } = {}): Promise<LinkReport> {
  const out: LinkReport = { hops: [], end: "unreachable", status: 0, title: "", text: "", login: false, scripted: false, file: null, domainAgeDays: null };
  const until = Date.now() + (o.browser ? 32_000 : 20_000);
  let opened = false;
  let login = false;
  let at: URL;
  try {
    at = new URL(start);
  } catch {
    return out;
  }
  for (;;) {
    at.username = at.password = at.hash = "";
    if (out.hops.length >= MAX_HOPS || out.hops.includes(at.href)) return { ...out, end: "too many hops" };
    out.hops.push(at.href);
    if (looksPersonal(at.href)) return { ...out, end: "personal link, not opened" };
    let got;
    try {
      got = await get(at, { maxBytes: FILE_BYTES, timeoutMs: Math.max(1, Math.min(10_000, until - Date.now())), ...o });
    } catch (e) {
      return { ...out, end: e instanceof Blocked || (e as Error).cause instanceof Blocked ? "blocked" : "unreachable" };
    }
    out.status = got.status;
    let next = got.status >= 300 && got.status < 400 ? (got.headers.location ?? null) : null;
    if (!next) {
      const type = realType(got.body);
      const html = type === "html" || /text\/html|xhtml/.test(got.headers["content-type"] ?? "");
      if (html) {
        const page = readPage(got.body.subarray(0, PAGE_BYTES).toString("utf8"));
        next = page.next;
        Object.assign(out, { title: page.title, text: page.text, login: page.login || login, scripted: page.scripted });
        // Once per link: it is slow, and a page could otherwise lead it on forever.
        if (o.browser && !opened && !next && !out.login && /<script/i.test(got.body.subarray(0, PAGE_BYTES).toString("latin1")) && !PICTURE_PAGES.test(at.hostname)) {
          opened = true;
          const shown = await openPage(o.browser, at.href, Math.min(13_000, until - Date.now()), o.allowPrivate);
          if (shown?.blocked) return { ...out, end: "blocked" };
          if (shown?.url) {
            const drawn = readPage(shown.html);
            out.login = login = drawn.login;
            out.title ||= drawn.title;
            if (drawn.text.length > out.text.length) out.text = drawn.text;
            const to = new URL(shown.url);
            to.username = to.password = to.hash = "";
            // Where it went is then looked at like any other redirect.
            if (!out.hops.includes(to.href)) next = to.href;
          }
        }
        if (!next && page.picture && PICTURE_PAGES.test(at.hostname)) {
          try {
            const pic = await get(new URL(page.picture, at), { maxBytes: FILE_BYTES, timeoutMs: 10_000, picture: true, ...o });
            if (pic.status === 200) out.file = await inspectFile(pic.body, "");
          } catch {
            // The page is still judged by its text.
          }
        }
      } else if (type !== "text" || /attachment/i.test(got.headers["content-disposition"] ?? "")) {
        const named = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(got.headers["content-disposition"] ?? "")?.[1];
        out.file = await inspectFile(got.body, named ?? at.pathname.split("/").pop() ?? "");
      } else out.text = got.body.subarray(0, 2000).toString("utf8");
    }
    if (next) {
      try {
        at = new URL(next, at);
        continue;
      } catch {
        return out;
      }
    }
    out.end = "ok";
    if (o.age !== false) out.domainAgeDays = await domainAge(at.hostname);
    return out;
  }
}
