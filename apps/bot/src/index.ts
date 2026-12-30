import { HeatWatch, NukeWatch, RaidWatch } from "@ancile/core";
import { Store } from "@ancile/db";
import { Client, Events, GatewayIntentBits, Partials } from "discord.js";
import { commands, menuCommands } from "./commands/index.ts";
import { errorText, type Bot } from "./context.ts";
import { readEnv, type Env } from "./env.ts";
import { listen } from "./events.ts";
import { startJobs } from "./jobs.ts";
import { startPresence } from "./presence.ts";
import { startDashboard } from "./dashboard.ts";
import { Services } from "./services.ts";

let env: Env;
try {
  env = readEnv(process.env);
} catch (e) {
  console.error(`Ancile can't start. Check your .env file:\n${(e as Error).message}`);
  process.exit(1);
}

const store = new Store(env.DATABASE_PATH);
const I = GatewayIntentBits;
const client = new Client({
  intents: [I.Guilds, I.GuildMembers, I.GuildModeration, I.GuildExpressions, I.GuildInvites, I.GuildMessages, I.GuildMessageReactions, I.MessageContent, I.GuildVoiceStates, I.GuildScheduledEvents],
  // Without these, reactions on older messages and edits of them aren't reported.
  partials: [Partials.Message, Partials.Reaction, Partials.User],
  // Nothing the bot posts can ping anyone unless that one message says so.
  allowedMentions: { parse: [] },
});

let stopJobs = () => {};

client.once(Events.ClientReady, async (ready) => {
  console.log(`Signed in as ${ready.user.tag}, in ${ready.guilds.cache.size} server(s).`);
  const services = new Services(env, store);
  const bot: Bot = { client: ready, store, env, nuke: new NukeWatch(), raid: new RaidWatch(), heat: new HeatWatch(), services };
  listen(bot);
  const stopPresence = startPresence(ready, env.STATUS);
  const stopWork = startJobs(bot);
  const stopDashboard = env.DASHBOARD_PORT && env.DASHBOARD_SECRET ? startDashboard(bot, { port: env.DASHBOARD_PORT, host: env.DASHBOARD_HOST, secret: env.DASHBOARD_SECRET }) : () => {};
  stopJobs = () => { stopWork(); stopPresence(); stopDashboard(); };
  console.log(`AI: ${services.judge ? env.AI_MODEL : "none"}. Inspector: ${services.inspects ? "on" : "off, so links aren't followed and files aren't opened"}.`);
  try {
    const body = [...commands.values(), ...menuCommands.values()].map((c) => c.data.toJSON());
    await (env.GUILD_ID ? ready.application.commands.set(body, env.GUILD_ID) : ready.application.commands.set(body));
    console.log(`Registered ${body.length} commands ${env.GUILD_ID ? "on the test server" : "everywhere"}.`);
  } catch (e) {
    console.error("Couldn't register the commands:", errorText(e));
  }
});

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  stopJobs();
  await client.destroy();
  store.close();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

client.login(env.DISCORD_TOKEN).catch(async (e) => {
  console.error("Couldn't sign in to Discord:", errorText(e));
  if (/disallowed intents/i.test(errorText(e))) console.error("Switch on Server Members Intent and Message Content Intent: https://discord.com/developers/applications > your app > Bot > Privileged Gateway Intents.");
  // Lets open connections close by themselves: a hard exit here crashes Node on Windows.
  process.exitCode = 1;
  await client.destroy();
  store.close();
});
