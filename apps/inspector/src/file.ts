import { createHash } from "node:crypto";
import { dangerousName } from "@ancile/core";
import { looksAtPicture, type PictureReport } from "./pictures.ts";

export interface FileReport {
  type: string;
  size: number;
  sha256: string;
  /** Names inside an archive, at most 50. */
  inside: string[];
  /** Plain reasons why this file is dangerous. */
  danger: string[];
  picture: PictureReport | null;
}

const starts = (b: Buffer, hex: string, at = 0) => b.subarray(at, at + hex.length / 2).toString("hex") === hex;

/** What a file really is, from its first bytes. */
export function realType(b: Buffer): string {
  if (starts(b, "4d5a")) return "windows program";
  if (starts(b, "7f454c46")) return "linux program";
  if (["cffaedfe", "cefaedfe", "feedface", "feedfacf", "cafebabe"].some((h) => starts(b, h))) return "program";
  if (starts(b, "4c00000001140200")) return "windows shortcut";
  if (starts(b, "2321")) return "script";
  if (starts(b, "504b0304") || starts(b, "504b0506")) return "zip";
  if (starts(b, "526172211a07")) return "rar";
  if (starts(b, "377abcaf271c")) return "7z";
  if (starts(b, "1f8b")) return "gzip";
  if (starts(b, "d0cf11e0a1b11ae1")) return "old office document";
  if (starts(b, "25504446")) return "pdf";
  if (starts(b, "89504e47")) return "png";
  if (starts(b, "ffd8ff")) return "jpeg";
  if (b.subarray(0, 4).toString("latin1") === "GIF8") return "gif";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  if (b.subarray(4, 8).toString("latin1") === "ftyp") return /avif|avis/.test(b.subarray(8, 24).toString("latin1")) ? "avif" : "video";
  if (starts(b, "1a45dfa3")) return "video";
  if (/^\s*<(?:!doctype html|html|head|script)/i.test(b.subarray(0, 512).toString("latin1"))) return "html";
  return b.subarray(0, 4096).includes(0) ? "unknown" : "text";
}

/**
 * Lists a zip's contents from its table at the end. Nothing is unpacked, so a zip bomb has nothing to explode.
 * Returns null when the table can't be read.
 */
export function listZip(b: Buffer): { names: string[]; locked: boolean; ratio: number } | null {
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (b.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return null;
  const count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  const names: string[] = [];
  let locked = false;
  let packed = 0;
  let full = 0;
  for (let n = 0; n < count && n < 10_000; n++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return names.length ? { names, locked, ratio: full / Math.max(1, packed) } : null;
    locked ||= (b.readUInt16LE(at + 8) & 1) === 1;
    packed += b.readUInt32LE(at + 20);
    full += b.readUInt32LE(at + 24);
    const len = b.readUInt16LE(at + 28);
    names.push(b.subarray(at + 46, at + 46 + len).toString("utf8"));
    at += 46 + len + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return { names, locked, ratio: full / Math.max(1, packed) };
}

const PICTURES = new Set(["png", "jpeg", "gif", "webp", "avif", "video"]);

export async function inspectFile(b: Buffer, name: string): Promise<FileReport> {
  const type = realType(b);
  const danger: string[] = [];
  let inside: string[] = [];
  const byName = dangerousName(name);
  if (byName) danger.push(byName);
  if (/program|shortcut/.test(type) && !byName) danger.push(`Really a ${type}, whatever the name says`);
  if (type === "zip") {
    const zip = listZip(b);
    if (zip) {
      inside = zip.names.slice(0, 50);
      const office = zip.names.includes("[Content_Types].xml");
      const bad = zip.names.find((n) => dangerousName(n));
      if (bad && !office) danger.push(`Contains a program: ${bad.slice(-80)}`);
      if (office && zip.names.some((n) => /vbaProject\.bin$/i.test(n))) danger.push("Office document with macros");
      if (zip.locked) danger.push("Archive locked with a password, so its contents can't be checked");
      if (zip.ratio > 200) danger.push("Zip bomb");
    } else danger.push("Damaged or disguised archive");
  }
  const picture = PICTURES.has(type) ? await looksAtPicture(b, type === "video").catch(() => null) : null;
  return { type, size: b.length, sha256: createHash("sha256").update(b).digest("hex"), inside, danger, picture };
}
