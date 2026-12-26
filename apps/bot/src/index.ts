import { Store } from "@ancile/db";
import { Client, Events, GatewayIntentBits, MessageFlags, RESTJSONErrorCodes, type Interaction } from "discord.js";
import { commands } from "./commands/index.ts";
import { UserError, type Context } from "./commands/types.ts";
import { banPort, isApiError } from "./discord.ts";
import { readEnv, type Env } from "./env.ts";
import { endDueBans } from "./tempbans.ts";

const TIMER_MS = 30_000;

let env: Env;
try {
  env = readEnv(process.env);
} catch (e) {
  console.error(`Ancile can't start. Check your .env file:\n${(e as Error).message}`);
  process.exit(1);
}

const store = new Store(env.DATABASE_PATH);
const ctx: Context = { store, sourceUrl: env.SOURCE_URL };
const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });

/** What to tell the person. Anything unexpected goes to the console, not to them. */
function explain(e: unknown): string {
  if (e instanceof UserError) return e.message;
  if (isApiError(e, RESTJSONErrorCodes.MissingPermissions, RESTJSONErrorCodes.MissingAccess)) return "Discord refused: I'm missing a permission. Run /setup to see which.";
  if (isApiError(e, RESTJSONErrorCodes.UnknownBan)) return "That person isn't banned.";
  if (e instanceof Error) console.error(e);
  return "Something went wrong and I can't tell if that went through. Check before trying again. The bot's console has the details.";
}

async function onInteraction(i: Interaction): Promise<void> {
  if (!i.isChatInputCommand() || !i.inCachedGuild()) return;
  const command = commands.get(i.commandName);
  if (!command) return;
  try {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await command.run(i, ctx);
  } catch (e) {
    const text = explain(e);
    if (i.deferred) await i.editReply({ content: text, embeds: [] }).catch(() => undefined);
  }
}

client.on(Events.InteractionCreate, (i) => void onInteraction(i));
client.on(Events.Error, (e) => console.error("Discord connection error:", e.message));

let timer: NodeJS.Timeout | undefined;
client.once(Events.ClientReady, async (ready) => {
  console.log(`Signed in as ${ready.user.tag}, in ${ready.guilds.cache.size} server(s).`);
  const port = banPort(ready, store);
  // Waits for one round to finish before planning the next, so rounds never overlap.
  const tick = async () => {
    await endDueBans(store, port).catch((e) => console.error("Temporary ban check failed:", e));
    timer = setTimeout(tick, TIMER_MS);
  };
  void tick();
  try {
    const body = [...commands.values()].map((c) => c.data.toJSON());
    await (env.GUILD_ID ? ready.application.commands.set(body, env.GUILD_ID) : ready.application.commands.set(body));
    console.log(`Registered ${body.length} commands ${env.GUILD_ID ? "on the test server" : "everywhere"}.`);
  } catch (e) {
    console.error("Couldn't register the commands:", e instanceof Error ? e.message : e);
  }
});

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  await client.destroy();
  store.close();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

client.login(env.DISCORD_TOKEN).catch(async (e) => {
  console.error("Couldn't sign in to Discord:", e instanceof Error ? e.message : e);
  // Lets open connections close by themselves: a hard exit here crashes Node on Windows.
  process.exitCode = 1;
  await client.destroy();
  store.close();
});
