import { EmbedBuilder, MessageFlags, PermissionFlagsBits, type GuildMember, type Interaction } from "discord.js";
import { need } from "./access.ts";
import { isStaff, settleReview } from "./cards.ts";
import type { Press, PressHandler } from "./commands/types.ts";
import { UserError, type Bot } from "./context.ts";
import { chooseRoles, pressRole } from "./menus.ts";
import { moderate } from "./moderate.ts";
import { undo } from "./operator.ts";
import { appealForm, fileAppeal, fileReport, settleAppeal } from "./reports.ts";
import { makeQuarantine, onSetup, setLevelRoles, switchLevels } from "./setup.ts";
import { endRaid } from "./security.ts";
import { checkCode, codeForm, newCode } from "./verify.ts";

const quiet = { flags: MessageFlags.Ephemeral } as const;

function memberOf(i: Press): GuildMember {
  if (!i.inCachedGuild()) throw new UserError("This only works on the server.");
  return i.member;
}

/** Does the work, then writes the outcome on the card and takes its buttons away. On an error the card stays usable. */
async function decide(i: Press, work: () => Promise<string>): Promise<void> {
  if (!i.isButton()) return;
  await i.deferUpdate();
  const text = await work();
  const first = i.message.embeds[0];
  const e = (first ? EmbedBuilder.from(first) : new EmbedBuilder()).addFields({ name: "Decision", value: text.slice(0, 1000) });
  await i.editReply({ embeds: [e], components: [] });
}

const typed = (i: Press) => (i.isModalSubmit() ? i.fields.getTextInputValue("text").trim() : "");

export const presses: Record<string, PressHandler> = {
  card: async (i, [id, choice], bot) => {
    const m = memberOf(i);
    need(bot, m, "review");
    if (choice === "remove") need(bot, m, "messages");
    await decide(i, () => settleReview(bot, m.guild, m, Number(id), choice ?? ""));
  },
  "appeal-yes": async (i, [id], bot) => {
    const m = memberOf(i);
    need(bot, m, "appeals");
    await decide(i, () => settleAppeal(bot, m.guild, m, Number(id), true));
  },
  "appeal-no": async (i, [id], bot) => {
    const m = memberOf(i);
    need(bot, m, "appeals");
    await decide(i, () => settleAppeal(bot, m.guild, m, Number(id), false));
  },
  release: async (i, [userId], bot) => {
    const m = memberOf(i);
    await decide(i, async () => {
      const out = await moderate(bot, m.guild, { by: m, targetId: userId!, action: { kind: "release" }, reason: "False alarm" });
      if (!out.ok) throw new UserError(out.why);
      return `<@${m.id}> released them.`;
    });
  },
  "raid-end": async (i, _args, bot) => {
    const m = memberOf(i);
    if (!m.permissions.has(PermissionFlagsBits.ManageGuild)) throw new UserError("You need the Manage Server permission for that.");
    need(bot, m, "security");
    await decide(i, async () => {
      await endRaid(bot, m.guild);
      return `<@${m.id}> ended raid mode. Invites work again.`;
    });
  },
  undo: async (i, [id], bot) => {
    const m = memberOf(i);
    if (!isStaff(m) && !m.permissions.any(["ManageChannels", "ManageRoles", "ManageGuild", "MoveMembers", "MuteMembers", "DeafenMembers", "ManageNicknames", "ManageThreads", "PinMessages", "ManageEvents", "ManageGuildExpressions", "CreateGuildExpressions"])) throw new UserError("Only staff can undo this.");
    await decide(i, () => undo(bot, m.guild, m, Number(id)));
  },

  "setup-level": (i, [level], bot) => onSetup(i, bot, (g) => setLevelRoles(bot, g, level!, i.isRoleSelectMenu() ? i.values : [])),
  "setup-levels": (i, [on], bot) => onSetup(i, bot, (g) => switchLevels(bot, g, on === "on")),
  "setup-quarantine": (i, _args, bot) => onSetup(i, bot, (g) => makeQuarantine(bot, g)),

  // Works in DMs too: that is where banned people press it.
  appeal: async (i, [guildId, number]) => {
    if (i.isButton()) await i.showModal(appealForm(guildId!, Number(number)));
  },
  "appeal-send": async (i, [guildId, number], bot) => {
    await i.deferReply(quiet);
    await i.editReply(await fileAppeal(bot, guildId!, Number(number), i.user.id, typed(i)));
  },
  report: async (i, [channelId, messageId], bot) => {
    const m = memberOf(i);
    await i.deferReply(quiet);
    const channel = await m.guild.channels.fetch(channelId!).catch(() => null);
    const message = channel?.isTextBased() && channel.permissionsFor(m).has("ViewChannel") ? await channel.messages.fetch(messageId!).catch(() => null) : null;
    if (!message) throw new UserError("That message is already gone.");
    await i.editReply(await fileReport(bot, message, m, typed(i)));
  },

  verify: async (i, _args, bot) => {
    const body = newCode(bot, memberOf(i));
    await i.reply({ ...body, ...quiet });
  },
  "verify-code": async (i) => {
    if (i.isButton()) await i.showModal(codeForm());
  },
  "verify-send": async (i, _args, bot) => {
    const m = memberOf(i);
    await i.deferReply(quiet);
    await i.editReply(await checkCode(bot, m, typed(i)));
  },

  role: async (i, [roleId], bot) => {
    const m = memberOf(i);
    if (!i.isButton()) return;
    await i.deferReply(quiet);
    await i.editReply(await pressRole(bot, m, i.message.id, roleId!));
  },
  roles: async (i, _args, bot) => {
    const m = memberOf(i);
    if (!i.isStringSelectMenu()) return;
    await i.deferReply(quiet);
    await i.editReply(await chooseRoles(bot, m, i.message.id, i.values));
  },
};

export const isPress = (i: Interaction): i is Press => i.isButton() || i.isModalSubmit() || i.isStringSelectMenu() || i.isRoleSelectMenu();

export async function onPress(i: Press, bot: Bot): Promise<void> {
  const [name = "", ...args] = i.customId.split(":");
  // "local" buttons are awaited where they were shown.
  if (name !== "local" && Object.hasOwn(presses, name)) await presses[name]!(i, args, bot);
}
