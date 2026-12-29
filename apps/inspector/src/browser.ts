import { execFile } from "node:child_process";

export interface Seen {
  /** Where the page ended up. Null when it went nowhere. */
  url: string | null;
  html: string;
  /** Tried to go to a private address. */
  blocked: boolean;
}

/** Runs inside the page, so a page made for it can lie. The answer may add a suspicion, never take one away. */
const READ = "location.href + '\\n' + document.documentElement.outerHTML.slice(0, 1000000)";

/**
 * Opens a page in Obscura (https://github.com/h4ckf0r0day/obscura) and lets its scripts run, to see where they lead.
 * A new process each time, so nothing is kept between links. Obscura itself refuses private addresses.
 * Null when it didn't work: that means unknown.
 */
export function openPage(path: string, url: string, timeoutMs: number, allowPrivate = false): Promise<Seen | null> {
  const seconds = Math.floor(timeoutMs / 1000) - 4;
  if (seconds < 1) return Promise.resolve(null);
  const args = ["--v8-flags=--max-old-space-size=256", "fetch", url, "--quiet", "--timeout", String(Math.min(seconds, 8)), "--wait", "3", "--eval", READ];
  if (allowPrivate) args.push("--allow-private-network");
  // Its own short list of variables: the inspector's secret is none of its business.
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMPDIR: "/tmp", HOME: "/tmp" };
  return new Promise((resolve) => {
    execFile(path, args, { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024, env, windowsHide: true }, (err, out, problem) => {
      if (err) {
        const blocked = /private\/internal IP|private network access is blocked/i.test(problem);
        // A page that takes too long is normal. A browser that can't start is for whoever runs this to fix.
        if (typeof err.code === "string") console.error(`Obscura didn't run (${err.code}): ${path}`);
        return resolve(blocked ? { url: null, html: "", blocked } : null);
      }
      const line = out.indexOf("\n");
      const at = out.slice(0, line).trim();
      resolve(line > 0 && /^https?:\/\//.test(at) ? { url: at, html: out.slice(line + 1), blocked: false } : null);
    });
  });
}
