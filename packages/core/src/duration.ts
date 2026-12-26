const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;
const LABELS = [["day", UNIT_MS.d], ["hour", UNIT_MS.h], ["minute", UNIT_MS.m], ["second", UNIT_MS.s]] as const;

/** Discord refuses longer timeouts. */
export const MAX_TIMEOUT_MS = 28 * UNIT_MS.d;
export const MAX_BAN_MS = 5 * 365 * UNIT_MS.d;

/** "90s", "10m", "1h30m", "2 days". Null when it isn't a duration: a guess here would be a wrong punishment. */
export function parseDuration(text: string): number | null {
  const clean = text.trim().toLowerCase();
  const part = /(\d{1,6})\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?)(?![a-z])\s*/y;
  let total = 0;
  let at = 0;
  while (at < clean.length) {
    part.lastIndex = at;
    const m = part.exec(clean);
    if (!m) return null;
    total += Number(m[1]) * UNIT_MS[m[2]![0] as keyof typeof UNIT_MS];
    at = part.lastIndex;
  }
  return total > 0 ? total : null;
}

export function formatDuration(ms: number): string {
  let left = ms;
  const out: string[] = [];
  for (const [label, size] of LABELS) {
    const n = Math.floor(left / size);
    if (n > 0) out.push(`${n} ${label}${n === 1 ? "" : "s"}`);
    left -= n * size;
  }
  return out.join(" ") || "0 seconds";
}
