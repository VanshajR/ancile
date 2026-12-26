import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, type GuildMember } from "discord.js";
import { drawCode, makeCode } from "./captcha.ts";
import { UserError, type Bot } from "./context.ts";
import { safeRole } from "./menus.ts";

const MINUTE = 60_000;
const WRONG_MAX = 5;
interface Try {
  /** Null once answered: each picture allows one answer. */
  code: string | null;
  wrong: number;
  until: number;
}
const tries = new Map<string, Try>();
const keyOf = (m: GuildMember) => `${m.guild.id}:${m.id}`;

function roleFor(bot: Bot, m: GuildMember): string {
  const id = bot.store.settings(m.guild.id).verifyRoleId;
  if (!id) throw new UserError("Verification is switched off here.");
  if (bot.store.quarantine(m.guild.id, m.id)) throw new UserError("You're in quarantine. Please wait for the staff.");
  if (m.roles.cache.has(id)) throw new UserError("You're already verified.");
  return id;
}

/** A new picture. Wrong answers stay counted, so asking for new pictures doesn't help a guesser. */
export function newCode(bot: Bot, m: GuildMember, now = Date.now()) {
  roleFor(bot, m);
  for (const [k, t] of tries) if (t.until < now) tries.delete(k);
  const old = tries.get(keyOf(m));
  if (old && old.wrong >= WRONG_MAX) throw new UserError("Too many wrong answers. Try again in 10 minutes.");
  const code = makeCode();
  tries.set(keyOf(m), { code, wrong: old?.wrong ?? 0, until: now + 10 * MINUTE });
  return {
    content: "Which letters and digits do you see? Can't read them? Press Verify again for others.",
    files: [new AttachmentBuilder(drawCode(code), { name: "code.png", description: "A picture with five letters or digits" })],
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId("verify-code").setLabel("Type them").setStyle(ButtonStyle.Primary))],
  };
}

export const codeForm = () =>
  new ModalBuilder().setCustomId("verify-send").setTitle("Verify").addLabelComponents(new LabelBuilder().setLabel("What does the picture say?").setTextInputComponent(new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(12)));

export async function checkCode(bot: Bot, m: GuildMember, answer: string, now = Date.now()): Promise<string> {
  const role = roleFor(bot, m);
  const t = tries.get(keyOf(m));
  if (!t || t.until < now) throw new UserError("That picture is too old. Press Verify again.");
  if (t.wrong >= WRONG_MAX) throw new UserError("Too many wrong answers. Try again in 10 minutes.");
  if (!t.code) throw new UserError("Press Verify again for a new picture.");
  if (answer.replace(/\s/g, "").toUpperCase() !== t.code) {
    t.wrong++;
    t.code = null;
    throw new UserError(t.wrong >= WRONG_MAX ? "Too many wrong answers. Try again in 10 minutes." : "That's not it. Press Verify again for a new picture.");
  }
  if (!safeRole(m.guild, role)) throw new UserError("I can't give the role right now. Please tell the staff.");
  await m.roles.add(role, "Ancile: verified");
  tries.delete(keyOf(m));
  return "Welcome! You're in.";
}
