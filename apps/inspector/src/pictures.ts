import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import jsqrModule from "jsqr";
import sharp from "sharp";
import { nsfwScore } from "./nsfw.ts";

const jsQR = jsqrModule as unknown as typeof jsqrModule.default;
const run = promisify(execFile);
const FRAMES = 4;
const SIDE = 768;
/** Refuses pictures that are small files but enormous once opened. */
const LIMIT = 60_000_000;

export interface PictureReport {
  /** JPEG, base64: several moments of a GIF or video, not only the first. */
  frames: string[];
  /** What QR codes in it say. */
  qr: string[];
  /** Text read from the picture. Empty when tesseract isn't installed. */
  text: string;
  /** 0 to 1. Null when the model isn't installed. */
  nsfw: number | null;
}

/** Evenly spread, always with the first and the last. A shocking last frame is a known trick. */
export const pickFrames = (total: number, want = FRAMES): number[] =>
  total <= want ? Array.from({ length: Math.max(1, total) }, (_, i) => i) : Array.from({ length: want }, (_, i) => Math.round((i * (total - 1)) / (want - 1)));

const small = (img: ReturnType<typeof sharp>) => img.resize(SIDE, SIDE, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).jpeg({ quality: 80 }).toBuffer();

async function withFile<T>(b: Buffer, work: (dir: string, file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "ancile-"));
  try {
    const file = join(dir, "in");
    await writeFile(file, b);
    return await work(dir, file);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Needs ffmpeg. Without it a video simply gives no frames. */
async function videoFrames(b: Buffer): Promise<Buffer[]> {
  return withFile(b, async (dir, file) => {
    const limits = { timeout: 15_000, maxBuffer: 64 * 1024 };
    const probe = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-show_entries", "format=duration", "-of", "csv=p=0", file], limits);
    const seconds = Math.min(3600, Number(probe.stdout.trim()) || 1);
    await run("ffmpeg", ["-nostdin", "-v", "error", "-threads", "1", "-protocol_whitelist", "file", "-i", file, "-vf", `fps=${FRAMES / seconds},scale=${SIDE}:${SIDE}:force_original_aspect_ratio=decrease`, "-frames:v", String(FRAMES), join(dir, "f%d.jpg")], limits);
    const files = (await readdir(dir)).filter((f) => f.endsWith(".jpg")).sort();
    return Promise.all(files.map((f) => readFile(join(dir, f))));
  }).catch(() => []);
}

async function stills(b: Buffer): Promise<Buffer[]> {
  const pages = (await sharp(b, { limitInputPixels: LIMIT }).metadata()).pages ?? 1;
  const out: Buffer[] = [];
  for (const page of pickFrames(Math.min(pages, 2000))) out.push(await small(sharp(b, { page, limitInputPixels: LIMIT })));
  return out;
}

async function readQr(jpeg: Buffer): Promise<string | null> {
  const { data, info } = await sharp(jpeg).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data || null;
}

/** Needs the tesseract program. */
async function readText(jpeg: Buffer): Promise<string> {
  return withFile(jpeg, async (_dir, file) => {
    const { stdout } = await run("tesseract", [file, "stdout", "-l", "eng", "--psm", "6"], { timeout: 8000, maxBuffer: 256 * 1024 });
    return stdout.replace(/\s+/g, " ").trim().slice(0, 1500);
  }).catch(() => "");
}

export async function looksAtPicture(b: Buffer, video: boolean): Promise<PictureReport> {
  const frames = video ? await videoFrames(b) : await stills(b);
  const qr = new Set<string>();
  let nsfw: number | null = null;
  for (const f of frames) {
    const code = await readQr(f).catch(() => null);
    if (code) qr.add(code.slice(0, 500));
    const score = await nsfwScore(f);
    if (score !== null) nsfw = Math.max(nsfw ?? 0, score);
  }
  const text = [...new Set(await Promise.all([frames[0], frames.at(-1)].filter((f, i, all) => f && all.indexOf(f) === i).map((f) => readText(f!))))].filter(Boolean).join(" ");
  return { frames: frames.map((f) => f.toString("base64")), qr: [...qr], text, nsfw };
}
