import { randomInt } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

/** Look-alikes (0/O, 1/I, 5/S, 2/Z, 8/B) are left out. */
const GLYPHS: Record<string, string> = {
  A: "0,6 3,0 6,6|1,4 5,4", C: "6,1 4,0 1,0 0,2 0,4 1,6 4,6 6,5", E: "6,0 0,0 0,6 6,6|0,3 4,3", F: "6,0 0,0 0,6|0,3 4,3", H: "0,0 0,6|6,0 6,6|0,3 6,3",
  K: "0,0 0,6|6,0 0,3 6,6", L: "0,0 0,6 6,6", M: "0,6 0,0 3,4 6,0 6,6", N: "0,6 0,0 6,6 6,0", P: "0,6 0,0 5,0 6,1 6,2 5,3 0,3", R: "0,6 0,0 5,0 6,1 6,2 5,3 0,3|3,3 6,6",
  T: "0,0 6,0|3,0 3,6", U: "0,0 0,5 1,6 5,6 6,5 6,0", V: "0,0 3,6 6,0", W: "0,0 1,6 3,2 5,6 6,0", X: "0,0 6,6|6,0 0,6", Y: "0,0 3,3 6,0|3,3 3,6",
  3: "0,0 6,0 3,3 6,4 5,6 0,6", 4: "5,6 5,0 0,4 6,4", 7: "0,0 6,0 2,6", 9: "6,3 1,3 0,2 0,1 1,0 5,0 6,1 6,4 4,6",
};
const LETTERS = Object.keys(GLYPHS);
const W = 260;
const H = 90;

export const makeCode = (length = 5) => Array.from({ length }, () => LETTERS[randomInt(LETTERS.length)]).join("");

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
  return out;
}

/** Draws the code as wobbly lines with noise. Greyscale PNG, made here so no image library is needed. */
export function drawCode(code: string): Buffer {
  const px = Buffer.alloc(W * H, 245);
  const dot = (x: number, y: number, r: number, v: number) => {
    for (let j = Math.floor(y - r); j <= y + r; j++) for (let i = Math.floor(x - r); i <= x + r; i++) if (i >= 0 && j >= 0 && i < W && j < H && (i - x) ** 2 + (j - y) ** 2 <= r * r) px[j * W + i] = v;
  };
  const line = (x1: number, y1: number, x2: number, y2: number, r: number, v: number) => {
    const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1)) + 1;
    for (let k = 0; k <= n; k++) dot(x1 + ((x2 - x1) * k) / n, y1 + ((y2 - y1) * k) / n, r, v);
  };
  const rnd = (lo: number, hi: number) => lo + (randomInt(1000) / 1000) * (hi - lo);
  [...code].forEach((ch, n) => {
    const angle = rnd(-0.35, 0.35);
    const size = rnd(5, 6.5);
    const cx = 32 + n * ((W - 64) / Math.max(1, code.length - 1)) + rnd(-3, 3);
    const cy = H / 2 + rnd(-9, 9);
    const at = (p: string): [number, number] => {
      const [gx, gy] = p.split(",").map(Number) as [number, number];
      const x = (gx - 3) * size + rnd(-1.5, 1.5);
      const y = (gy - 3) * size + rnd(-1.5, 1.5);
      return [cx + x * Math.cos(angle) - y * Math.sin(angle), cy + x * Math.sin(angle) + y * Math.cos(angle)];
    };
    for (const stroke of GLYPHS[ch]!.split("|")) {
      const points = stroke.split(" ").map(at);
      for (let k = 1; k < points.length; k++) line(...points[k - 1]!, ...points[k]!, 2, 40 + randomInt(40));
    }
  });
  for (let k = 0; k < 6; k++) line(rnd(0, W), rnd(0, H), rnd(0, W), rnd(0, H), 1, 90 + randomInt(60));
  for (let k = 0; k < 700; k++) dot(randomInt(W), randomInt(H), 0.6, randomInt(255));

  const raw = Buffer.alloc((W + 1) * H);
  for (let y = 0; y < H; y++) px.copy(raw, y * (W + 1) + 1, y * W, (y + 1) * W);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0);
  head.writeUInt32BE(H, 4);
  head[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
