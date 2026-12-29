import { ActivityType, type Client } from "discord.js";

const EVERY_MS = 5 * 60_000;

/** What the bot shows under its name, in turn. A fixed text from STATUS replaces them all. */
export function statusLines(servers: number, fixed?: string): string[] {
  if (fixed) return [fixed.slice(0, 128)];
  return [
    `Guarding ${servers} ${servers === 1 ? "server" : "servers"}`,
    "/setup checks your server for weak spots",
    "Right-click a message > Apps > Report message",
    "/why shows your own record",
  ];
}

/** Sets the status now and turns it every few minutes. Returns a stop function. */
export function startPresence(client: Client<true>, fixed?: string): () => void {
  let turn = 0;
  const show = () => {
    const lines = statusLines(client.guilds.cache.size, fixed);
    const state = lines[turn++ % lines.length]!;
    client.user.setPresence({ status: "online", activities: [{ name: "Custom Status", type: ActivityType.Custom, state }] });
  };
  show();
  const timer = setInterval(show, EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
