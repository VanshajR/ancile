import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { inspectFile, listZip, realType } from "../src/file.ts";
import { inspectLink, readPage } from "../src/link.ts";
import { get, isPublicAddress } from "../src/net.ts";
import { pickFrames } from "../src/pictures.ts";

process.env.NSFW_MODEL = "off";

let base = "";
const seen: string[] = [];
const server = http.createServer((req, res) => {
  seen.push(req.url!);
  const go = (to: string) => res.writeHead(302, { location: to }).end();
  if (req.url === "/a") return go("/b");
  if (req.url === "/b") return res.writeHead(200, { "content-type": "text/html" }).end(`<meta http-equiv="refresh" content="0; url='/end?x=1&amp;y=2'">`);
  if (req.url?.startsWith("/end")) return res.writeHead(200, { "content-type": "text/html" }).end(`<title>Log in &amp; win</title><script>ignored()</script><form><input name=p type="password"></form>`);
  if (req.url === "/loop") return go("/loop2");
  if (req.url === "/loop2") return go("/loop");
  if (req.url?.startsWith("/deep")) return go(`/deep${Number(req.url.slice(5)) + 1}`);
  if (req.url === "/token") return go(`/reset?token=${"a".repeat(30)}`);
  if (req.url === "/file") return res.writeHead(200, { "content-disposition": 'attachment; filename="cute.png"' }).end(Buffer.from("4d5a900003000000", "hex"));
  if (req.url?.startsWith("/js-")) {
    const script = {
      "/js-late": "setTimeout(() => location.replace('/end'), 1200)",
      "/js-hidden": "const k = ['loca', 'tion', '/e', 'nd']; window[k[0] + k[1]] = k[2] + k[3]",
      "/js-drawn": "const i = document.createElement('input'); i.type = 'pass' + 'word'; document.body.append(i)",
      "/js-file": "location.href = '/file'",
      "/js-plain": "document.body.append('hello')",
      "/js-stuck": "for (;;) {}",
    }[req.url];
    return res.writeHead(200, { "content-type": "text/html" }).end(`<body><p>${"An ordinary page. ".repeat(20)}</p><script>${script}</script>`);
  }
  if (req.url === "/meta") return go("file:///etc/passwd");
  if (req.url === "/big") {
    res.writeHead(200);
    const t = setInterval(() => res.write(Buffer.alloc(100_000)), 1);
    res.on("close", () => clearInterval(t));
    return;
  }
  res.writeHead(404).end();
});
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
const local = { allowPrivate: true, age: false } as const;

test("private and special addresses are never public", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1", "nonsense"]) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("links into the local network are blocked, however they are written", async () => {
  const { port } = server.address() as AddressInfo;
  const count = seen.length;
  for (const u of [`http://127.0.0.1:${port}/a`, "http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://localhost/", "http://169.254.169.254/latest/meta-data/", "ftp://example.com/", "file:///etc/passwd"]) {
    assert.equal((await inspectLink(u, { age: false })).end, "blocked", u);
  }
  assert.equal(seen.length, count, "nothing may arrive at the local server");
});

test("redirects are followed to the end, through headers and pages", async () => {
  const r = await inspectLink(`${base}/a`, local);
  assert.deepEqual(r.hops.map((h) => h.replace(base, "")), ["/a", "/b", "/end?x=1&y=2"]);
  assert.deepEqual([r.end, r.title, r.login, r.text], ["ok", "Log in & win", true, "Log in & win"]);
});

test("loops, long chains, one-time links and other protocols stop", async () => {
  assert.equal((await inspectLink(`${base}/loop`, local)).end, "too many hops");
  assert.equal((await inspectLink(`${base}/deep0`, local)).hops.length, 10);
  const n = seen.length;
  assert.equal((await inspectLink(`${base}/token`, local)).end, "personal link, not opened");
  assert.deepEqual(seen.slice(n), ["/token"], "the one-time link itself must not be visited");
  assert.equal((await inspectLink(`${base}/meta`, local)).end, "blocked");
});

const browser = process.env.OBSCURA_PATH;
test("scripts are run to see where they lead", { skip: !browser && "needs OBSCURA_PATH", concurrency: true }, async (t) => {
  const look = (path: string) => inspectLink(`${base}${path}`, { ...local, browser });
  await Promise.all([
    ...["/js-late", "/js-hidden"].map((p) => t.test(p, async () => {
      const r = await look(p);
      assert.deepEqual([r.hops.at(-1), r.end, r.login], [`${base}/end`, "ok", true]);
    })),
    t.test("a drawn login", async () => assert.equal((await look("/js-drawn")).login, true)),
    t.test("a jump to a program", async () => assert.ok((await look("/js-file")).file?.danger.length)),
    t.test("an ordinary page", async () => {
      const r = await look("/js-plain");
      assert.deepEqual([r.hops.length, r.end, r.login, r.scripted], [1, "ok", false, false]);
    }),
    t.test("a page that never finishes", async () => assert.equal((await look("/js-stuck")).end, "ok")),
  ]);
});

test("a browser that is missing changes nothing", async () => {
  const r = await inspectLink(`${base}/js-late`, { ...local, browser: "/no/such/program" });
  assert.deepEqual([r.end, r.login, r.hops.length], ["ok", false, 1]);
});

test("downloads are recognised by content, and endless answers are cut", async () => {
  const r = await inspectLink(`${base}/file`, local);
  assert.equal(r.file?.type, "windows program");
  assert.equal(r.file?.danger.length, 1);
  const big = await get(new URL(`${base}/big`), { maxBytes: 500_000, timeoutMs: 5000, allowPrivate: true });
  assert.deepEqual([big.cut, big.body.length], [true, 500_000]);
});

/** A zip with only what the listing reads. */
function zip(names: string[], o: { locked?: boolean; full?: number } = {}): Buffer {
  const table = names.map((n) => {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(o.locked ? 1 : 0, 8);
    h.writeUInt32LE(100, 20);
    h.writeUInt32LE(o.full ?? 100, 24);
    h.writeUInt16LE(Buffer.byteLength(n), 28);
    return Buffer.concat([h, Buffer.from(n)]);
  });
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(4, 16);
  return Buffer.concat([Buffer.from("504b0304", "hex"), ...table, end]);
}

test("archives are read without unpacking", async () => {
  const danger = async (b: Buffer, name = "x.zip") => (await inspectFile(b, name)).danger.join();
  assert.equal(await danger(zip(["readme.txt", "pics/a.png"])), "");
  assert.match(await danger(zip(["readme.txt", "setup/Game.EXE"])), /Contains a program/);
  assert.match(await danger(zip(["a.txt"], { locked: true })), /password/);
  assert.match(await danger(zip(["a.txt"], { full: 1_000_000 })), /Zip bomb/);
  assert.match(await danger(zip(["[Content_Types].xml", "word/vbaProject.bin"]), "cv.docm"), /macros/);
  assert.equal(await danger(zip(["[Content_Types].xml", "word/document.xml"]), "cv.docx"), "");
  assert.match(await danger(Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.alloc(100)])), /Damaged/);
  assert.equal(listZip(Buffer.alloc(3)), null);
});

test("GIFs: frames from the whole length, not only the start", async () => {
  assert.deepEqual([pickFrames(1), pickFrames(3), pickFrames(100)], [[0], [0, 1, 2], [0, 33, 66, 99]]);
  const frame = (c: string) => sharp({ create: { width: 40, height: 40, channels: 3, background: c } }).png().toBuffer();
  const gif = await sharp(await Promise.all(["#fff", "#ddd", "#bbb", "#999", "#777", "#f00"].map(frame)), { join: { animated: true } }).gif({ delay: [100, 100, 100, 100, 100, 100] }).toBuffer();
  assert.equal(realType(gif), "gif");
  const r = await inspectFile(gif, "a.gif");
  assert.equal(r.picture?.frames.length, 4);
  const { channels } = await sharp(Buffer.from(r.picture!.frames.at(-1)!, "base64")).stats();
  assert.ok(channels[0]!.mean > 200 && channels[1]!.mean < 60, "the last frame is the red one");
});

test("pages: jumping scripts are noticed, ordinary pages aren't", () => {
  assert.equal(readPage(`<script>window.location="https://x.example"</script>`).scripted, true);
  assert.equal(readPage(`<p>${"words ".repeat(60)}</p><script>location.href</script>`).scripted, false);
});

test("a page made to be slow is read quickly", () => {
  const t = performance.now();
  for (const u of ["<", "<a", "<script>", "<title>", "&", "<meta ", '<meta property="og:image" ', "<input ", "<meta a=b>", "<!--", " ", "location.", "a=", "<svg></svg"]) readPage(u.repeat(Math.floor((1024 * 1024) / u.length)));
  assert.ok(performance.now() - t < 5000, `took ${Math.round(performance.now() - t)} ms`);
});

test("pages: hidden parts, comments, odd spelling and quotes", () => {
  const p = readPage(`<!-- <title>no</title> --><TITLE> Win &amp; go </TITLE><script>var a = "<input type=password>"</script><p>1 < 2 yes</p><META content='0; URL=https://x.example/a?b=1&amp;c=2' HTTP-EQUIV="Refresh"><meta content="https://i.example/p.gif" property="og:image"><Input Type=PASSWORD>`);
  assert.deepEqual(p, { title: "Win & go", text: "Win & go 1 < 2 yes", login: true, scripted: false, next: "https://x.example/a?b=1&c=2", picture: "https://i.example/p.gif" });
  assert.equal(readPage(`<script>window.location = "https://x.example"</script>`).scripted, true);
  assert.equal(readPage(`<script>"<input type=password>"</script>`).login, false);
});

test("a picture is asked for as a picture, because Tenor and Giphy send a page to anyone who also takes those", async () => {
  const asked: (string | undefined)[] = [];
  const s = http.createServer((req, res) => (asked.push(req.headers.accept), res.end("x")));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const url = new URL(`http://127.0.0.1:${(s.address() as AddressInfo).port}/`);
  await get(url, { maxBytes: 100, timeoutMs: 5000, allowPrivate: true, picture: true });
  await get(url, { maxBytes: 100, timeoutMs: 5000, allowPrivate: true });
  s.close();
  assert.doesNotMatch(asked[0]!, /html|\*\/\*/);
  assert.match(asked[1]!, /html/);
});
