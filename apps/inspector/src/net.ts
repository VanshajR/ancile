import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/** Addresses that are not the open internet. A link must never reach the host's own network or a cloud's metadata service. */
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) PRIVATE.addSubnet(net, bits, "ipv4");
/** Only 2000::/3 is public, minus the ranges inside it that tunnel to IPv4 or are for examples. */
const PUBLIC6 = new BlockList();
PUBLIC6.addSubnet("2000::", 3, "ipv6");
const NOT6 = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) NOT6.addSubnet(net, bits, "ipv6");

export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return !PRIVATE.check(address, "ipv4");
  return kind === 6 && PUBLIC6.check(address, "ipv6") && !NOT6.check(address, "ipv6");
}

export class Blocked extends Error {}

/** Checks the address that is actually connected to, so a name that changes its answer in between gains nothing. */
const guardedLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, { ...options, all: true }, (err, list) => {
    if (err) return done(err, "", 0);
    const bad = list.find((a) => !isPublicAddress(a.address));
    if (bad || !list.length) return done(new Blocked("private address"), "", 0);
    if (options.all) (done as unknown as (e: null, l: typeof list) => void)(null, list);
    else done(null, list[0]!.address, list[0]!.family);
  });
};

export interface Got {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  /** The body was longer than allowed and is cut off. */
  cut: boolean;
}

export interface GetOptions {
  maxBytes: number;
  timeoutMs: number;
  /** Asks for the picture itself. Tenor and Giphy send a web page to anyone who also accepts those. */
  picture?: boolean;
  /** Tests only: lets a local server stand in for the internet. */
  allowPrivate?: boolean;
}

/** One request, no redirects, no cookies, no memory. */
export function get(url: URL, o: GetOptions): Promise<Got> {
  return new Promise((resolve, reject) => {
    if (url.protocol !== "http:" && url.protocol !== "https:") return reject(new Blocked("not a web address"));
    if (!o.allowPrivate) {
      if (url.port && url.port !== "80" && url.port !== "443") return reject(new Blocked("unusual port"));
      const literal = url.hostname.replace(/^\[|\]$/g, "");
      // For a bare IP no lookup happens, so it is checked here.
      if (isIP(literal) && !isPublicAddress(literal)) return reject(new Blocked("private address"));
    }
    const req = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: "GET",
        agent: false,
        signal: AbortSignal.timeout(o.timeoutMs),
        ...(!o.allowPrivate && { lookup: guardedLookup }),
        headers: {
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
          accept: o.picture ? "image/*,video/*;q=0.9" : "text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.8",
          "accept-language": "en",
          "accept-encoding": "identity",
        },
      },
      (res) => {
        const parts: Buffer[] = [];
        let size = 0;
        const finish = (cut: boolean) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts).subarray(0, o.maxBytes), cut });
        res.on("data", (d: Buffer) => {
          parts.push(d);
          size += d.length;
          if (size > o.maxBytes) {
            finish(true);
            res.destroy();
          }
        });
        res.on("end", () => finish(false));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}
