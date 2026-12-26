/**
 * Finds slurs through the usual disguises: look-alike letters, digits for letters, stretched letters, spaces between them.
 * Patterns match a WHOLE cleaned word, never a part, so ordinary words that contain the same letters pass.
 * `split` patterns are also tried on neighbouring words glued together. Only patterns with no innocent two-word spelling may
 * use it: "go ok" would glue into one of the others.
 */
interface Slur { re: RegExp; split: boolean }

const TAIL = "(?:e+r+|a+h*|a+r+|u+h*|u+r+|r+|e+h+)(?:s|z)*";
const PADDED = new RegExp(`^n+[iyl]+[a-z]{1,2}[gq]{2,}h*${TAIL}$`);
const PADDED_HEAD = /^n+[iyl]+[a-z]{1,2}$/;

const SLURS: Slur[] = [
  { re: new RegExp(`^n+[iyl]+h*[gq]h*[gq]+h*${TAIL}$`), split: true },
  { re: new RegExp(`^n+[iyl]*h+[gq]+h*${TAIL}$`), split: true },
  { re: /^n+(?:[gq]{2,}(?:e+r+|a+h*|u+h*|r+)|[gq]+e+r+|[gq]+r+)(?:s|z)*$/, split: true },
  { re: /^n+[iyl]+[gq]a+h*(?:s|z)*$/, split: true },
  { re: PADDED, split: false },
  { re: /^f+a+g+(?:o+t+|i+t+)?(?:s|z)*$/, split: true },
  { re: /^t+r+a+n+n+(?:y|i+e+)(?:s|z)*$/, split: true },
  { re: /^k+i+k+e+(?:s|z)*$/, split: false },
  { re: /^s+p+i+c+(?:s|z)*$/, split: false },
  { re: /^g+o+o+k+(?:s|z)*$/, split: false },
  { re: /^c+h+i+n+k+(?:s|z)*$/, split: false },
  { re: /^w+e+t+b+a+c+k+(?:s|z)*$/, split: false },
];
/** A country. Only a slur when it is split up, shouted, or the whole message. */
const COUNTRY = /^n+[iyl]+[gq]e+r+(?:s|z)*$/;
/** "a chink in the armour" */
const IDIOM = /\bchinks?\s+(?:in|of)\b/i;

const LEET: Record<string, string> = { 0: "o", 1: "i", "!": "i", "|": "i", 3: "e", 4: "a", "@": "a", 5: "s", $: "s", 7: "t", "+": "t", 9: "g", 6: "g", 8: "b" };
const TWINS: Record<string, string> = {
  а: "a", е: "e", ё: "e", і: "i", ї: "i", о: "o", р: "p", с: "c", у: "y", х: "x", к: "k", г: "r", н: "h", т: "t", в: "b", м: "m", ѕ: "s", ј: "j", ԁ: "d", ո: "n",
  α: "a", ε: "e", ι: "i", ο: "o", ρ: "p", κ: "k", τ: "t", ν: "v", ɡ: "g", ı: "i",
};

/** Lower case, no accents or invisible characters, look-alike letters turned into plain ones. */
export const fold = (text: string): string =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{Mn}\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]/gu, "")
    .replace(/[\u0261\u0131\u0370-\u058f]/g, (c) => TWINS[c] ?? c);

/** Digits and signs that stand for letters. */
export const unleet = (folded: string): string => folded.replace(/[01!|3@4$57+698]/g, (c) => LEET[c] ?? c);

const clean = (word: string) => unleet(fold(word).replace(/^[!|+]+|[!|+]+$/g, "")).replace(/[^a-z]/g, "");

const MAX_GLUED = 14;

/** The offending piece of text, or null. */
export function findSlur(content: string): string | null {
  const words = content.split(/\s+/).filter(Boolean).slice(0, 1000);
  const hits = (w: string, set: Slur[]) => w.length > 0 && set.some((p) => p.re.test(w));
  const idiom = IDIOM.test(content);
  for (const w of words) {
    const c = clean(w);
    if (hits(c, SLURS) && !(idiom && c.startsWith("chink"))) return w;
    if (COUNTRY.test(c)) {
      const letters = w.replace(/[^\p{L}]/gu, "");
      if (words.length <= 2 || (letters.length >= 4 && letters === letters.toUpperCase())) return w;
    }
    for (const part of w.split(/[^\p{L}\p{N}@$!|+]+/u)) if (part && part !== w && hits(clean(part), SLURS)) return part;
  }
  const glueable = SLURS.filter((p) => p.split);
  const cleaned = words.map(clean);
  for (let i = 0; i < cleaned.length; i++) {
    let glued = cleaned[i]!;
    for (let j = i + 1; j < cleaned.length; j++) {
      glued += cleaned[j]!;
      if (glued.length > MAX_GLUED) break;
      const span = cleaned.slice(i, j + 1);
      const singles = span.every((t) => t.length === 1);
      // Single letters only count as the whole run, not as a slice of a longer spelled-out word.
      if (singles && (cleaned[i - 1]?.length === 1 || cleaned[j + 1]?.length === 1)) continue;
      let padded = false;
      if (PADDED.test(glued)) {
        const k = span.findIndex((t, n) => n > 0 && /^[gq]{2}/.test(t));
        padded = singles || (k > 0 && PADDED_HEAD.test(span.slice(0, k).join("")));
      }
      if (hits(glued, glueable) || COUNTRY.test(glued) || padded) return words.slice(i, j + 1).join(" ");
    }
  }
  return null;
}

/** One entry per word; each is the fixed parts between its stars. */
export type WordPattern = string[][];

/** A word or phrase written by staff. Whole words by default; "*" stands for any letters: "*coin*". */
export const wordPattern = (text: string): WordPattern => fold(text).trim().split(/\s+/).map((w) => w.replace(/\*+/g, "*").split("*"));

/**
 * Done by hand and not as a regular expression: those try every way to spread several stars, so "*a*a*a*a*b" could
 * freeze the bot. Taking the first place each part fits is enough here, because a star never leaves its word.
 */
function finds(words: WordPattern, text: string): boolean {
  const letter = new Uint8Array(text.length + 1);
  let at = 0;
  for (const ch of text) {
    if (/[\p{L}\p{N}_]/u.test(ch)) letter.fill(1, at, at + ch.length);
    at += ch.length;
  }
  // Where the run of letters around each position ends.
  const runEnd = new Uint32Array(text.length + 1).fill(text.length);
  for (let n = text.length - 1; n >= 0; n--) runEnd[n] = letter[n] ? runEnd[n + 1]! : n;
  const space = (n: number) => n < text.length && /\s/.test(text[n]!);

  const wordAt = (parts: string[], start: number): number => {
    if (!text.startsWith(parts[0]!, start)) return -1;
    let pos = start + parts[0]!.length;
    for (let k = 1; k < parts.length; k++) {
      const part = parts[k]!;
      const end = runEnd[pos]!;
      if (k === parts.length - 1) {
        // The last part has to finish the word, so it can only sit in one place.
        for (let n = part ? pos : end; n <= end; n++) if (text.startsWith(part, n) && !letter[n + part.length]) return n + part.length;
        return -1;
      }
      // Only looks inside this word, so a long text isn't searched again and again.
      const found = text.slice(pos, end + part.length).indexOf(part);
      if (found < 0) return -1;
      pos += found + part.length;
    }
    return letter[pos] ? -1 : pos;
  };

  for (let start = 0; start < text.length; start++) {
    if (start > 0 && letter[start - 1]) continue;
    let pos = start;
    for (const [k, parts] of words.entries()) {
      if (k > 0) {
        if (!space(pos)) { pos = -1; break; }
        while (space(pos)) pos++;
      }
      pos = wordAt(parts, pos);
      if (pos < 0) break;
    }
    if (pos > start) return true;
  }
  return false;
}

export function matchesWord(pattern: WordPattern, content: string): boolean {
  const f = fold(content);
  return finds(pattern, f) || finds(pattern, unleet(f));
}
