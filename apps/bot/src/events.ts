import { Events, MessageFlags, RESTJSONErrorCodes, type Client, type Interaction, type Message, type MessageReaction, type PartialMessageReaction, type PartialUser, type User } from "discord.js";
import { commands, menuCommands } from "./commands/index.ts";
import { errorText, isPerson, UserError, type Bot } from "./context.ts";
import { isApiError } from "./discord.ts";
import { need } from "./access.ts";
import { commandCapability } from "@ancile/core";
import { careFor } from "./jobs.ts";
import { reactRole } from "./menus.ts";
import { onEdit, onMessage } from "./messages.ts";
import { isTagged, onRequest } from "./operator.ts";
import { isPress, onPress } from "./presses.ts";
import { hideFromQuarantine } from "./setup.ts";
import { onAudit, onJoin, structureChanged } from "./security.ts";

/** What to tell the person. Anything unexpected goes to the console, not to them. */
export function explain(e: unknown): string {
  if (e instanceof UserError) return e.message;
  if (isApiError(e, RESTJSONErrorCodes.MissingPermissions, RESTJSONErrorCodes.MissingAccess)) return "Discord refused: I'm missing a permission. Run /setup to see which.";
  if (isApiError(e, RESTJSONErrorCodes.UnknownBan)) return "That person isn't banned.";
  console.error(e);
  return "Something went wrong and I can't tell if that went through. Check before trying again. The bot's console has the details.";
}

export async function onInteraction(i: Interaction, bot: Bot): Promise<void> {
  try {
    if (i.isChatInputCommand() && i.inCachedGuild()) {
      const command = commands.get(i.commandName);
      if (!command) return;
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const cap = commandCapability(i.commandName, i.options.getSubcommand(false));
      if (cap) need(bot, i.member, cap);
      await command.run(i, bot);
    } else if (i.isMessageContextMenuCommand() && i.inCachedGuild()) await menuCommands.get(i.commandName)?.run(i, bot);
    else if (isPress(i)) await onPress(i, bot);
  } catch (e) {
    const content = explain(e);
    if (!i.isRepliable()) return;
    // After deferUpdate the "reply" is the card itself, which must not be overwritten.
    const own = i.deferred && !(i.isMessageComponent() && !i.ephemeral);
    await (own ? i.editReply({ content, embeds: [], components: [] }) : i.replied || i.deferred ? i.followUp({ content, flags: MessageFlags.Ephemeral }) : i.reply({ content, flags: MessageFlags.Ephemeral })).catch(() => undefined);
  }
}

async function onReaction(bot: Bot, r: MessageReaction | PartialMessageReaction, user: User | PartialUser, on: boolean): Promise<void> {
  const { message } = r;
  if (!message.guildId || user.id === bot.client.user.id || !bot.store.menu(message.guildId, message.id)) return;
  const guild = bot.client.guilds.cache.get(message.guildId);
  const member = await guild?.members.fetch(user.id).catch(() => null);
  if (!member || member.user.bot) return;
  const off = await reactRole(bot, member, message.id, { id: r.emoji.id, name: r.emoji.name }, on);
  if (!off.length) return;
  const full = message.partial ? await message.fetch() : message;
  for (const x of full.reactions.cache.values()) {
    if (off.includes(x.emoji.id ?? (x.emoji.name ?? "").replace(/\ufe0f/g, ""))) await x.users.remove(member.id).catch(() => undefined);
  }
}

async function onText(bot: Bot, m: Message): Promise<void> {
  if (!m.inGuild() || !isPerson(bot.env, m.guildId, m.author) || m.webhookId || m.system) return;
  await onMessage(bot, m);
  if (await isTagged(bot, m)) await onRequest(bot, m);
}

/** Connects Discord's events to the features. */
export function listen(bot: Bot): void {
  const client: Client = bot.client;
  // One failing message must never take the bot down.
  const safe = <A extends unknown[]>(name: string, work: (...a: A) => unknown) => (...a: A) => {
    void (async () => work(...a))().catch((e) => console.error(`${name} failed:`, e instanceof Error ? (e.stack ?? e.message) : e));
  };
  client.on(Events.InteractionCreate, safe("Interaction", (i) => onInteraction(i, bot)));
  client.on(Events.MessageCreate, safe("Message check", (m) => onText(bot, m)));
  client.on(Events.MessageUpdate, safe("Edit check", (before, m) => onEdit(bot, before, m)));
  client.on(Events.MessageDelete, safe("Menu clean-up", (m) => m.guildId && bot.store.deleteMenu(m.guildId, m.id)));
  client.on(Events.MessageReactionAdd, safe("Reaction role", (r, u) => onReaction(bot, r, u, true)));
  client.on(Events.MessageReactionRemove, safe("Reaction role", (r, u) => onReaction(bot, r, u, false)));
  client.on(Events.GuildMemberAdd, safe("Join check", (m) => onJoin(bot, m)));
  client.on(Events.GuildAuditLogEntryCreate, safe("Anti-nuke", (entry, guild) => onAudit(bot, entry, guild)));
  client.on(Events.GuildCreate, safe("First backup", (g) => careFor(bot, g)));
  for (const e of [Events.ChannelCreate, Events.ChannelDelete] as const) client.on(e, safe("Backup", (c) => "guild" in c && structureChanged(bot, c.guild)));
  client.on(Events.ChannelCreate, safe("Quarantine", (c) => hideFromQuarantine(bot, c)));
  client.on(Events.ChannelUpdate, safe("Backup", (_old, c) => "guild" in c && structureChanged(bot, c.guild)));
  for (const e of [Events.GuildRoleCreate, Events.GuildRoleDelete] as const) client.on(e, safe("Backup", (r) => structureChanged(bot, r.guild)));
  client.on(Events.GuildRoleUpdate, safe("Backup", (_old, r) => structureChanged(bot, r.guild)));
  client.on(Events.Error, (e) => console.error("Discord connection error:", errorText(e)));
}
