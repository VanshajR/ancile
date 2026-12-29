import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import { inspectFile } from "./file.ts";
import { inspectLink } from "./link.ts";
import { get } from "./net.ts";

const secret = process.env.INSPECTOR_SECRET ?? "";
if (secret.length < 16) {
  console.error("The inspector can't start: INSPECTOR_SECRET must be at least 16 characters.");
  process.exit(1);
}
const digest = (s: string) => createHash("sha256").update(s).digest();
const wanted = digest(`Bearer ${secret}`);

const obscura = process.env.OBSCURA_PATH;
const browser = obscura && existsSync(obscura) ? obscura : undefined;
console.log(browser ? "Scripts on linked pages: opened in Obscura." : "Scripts on linked pages: not run.");

const MAX_RUNNING = 4;
const MAX_WAITING = 50;
const FILE_BYTES = 25 * 1024 * 1024;
let running = 0;
const waiting: (() => void)[] = [];

/** A flood of links must not eat all memory: a few at a time, and past a point the answer is no. */
async function takeTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_RUNNING) {
    if (waiting.length >= MAX_WAITING) throw new Error("busy");
    await new Promise<void>((go) => waiting.push(go));
  }
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

async function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const part of req) {
    text += String(part);
    if (text.length > 20_000) throw new Error("too long");
  }
  return JSON.parse(text) as Record<string, unknown>;
}

const server = http.createServer(async (req, res) => {
  const send = (status: number, data: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
  if (req.url === "/health") return send(200, { ok: true });
  if (req.method !== "POST" || !timingSafeEqual(digest(req.headers.authorization ?? ""), wanted)) return send(401, { error: "no" });
  try {
    const b = await body(req);
    const url = String(b.url ?? "");
    if (req.url === "/link") return send(200, await takeTurn(() => inspectLink(url, { browser })));
    if (req.url === "/file") {
      return send(200, await takeTurn(async () => {
        const got = await get(new URL(url), { maxBytes: FILE_BYTES, timeoutMs: 20_000 });
        if (got.status !== 200) throw new Error(`answer ${got.status}`);
        return inspectFile(got.body, String(b.name ?? ""));
      }));
    }
    send(404, { error: "no such thing" });
  } catch (e) {
    send(502, { error: e instanceof Error ? e.message : "failed" });
  }
});

const port = Number(process.env.INSPECTOR_PORT ?? 8787);
server.listen(port, process.env.INSPECTOR_HOST ?? "127.0.0.1", () => console.log(`Inspector ready on port ${port}.`));
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => server.close(() => process.exit(0)));
