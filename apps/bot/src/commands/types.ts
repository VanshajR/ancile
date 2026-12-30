import type { ButtonInteraction, ContextMenuCommandBuilder, MessageContextMenuCommandInteraction, ModalSubmitInteraction, RoleSelectMenuInteraction, SharedSlashCommand, StringSelectMenuInteraction } from "discord.js";
import type { Bot } from "../context.ts";
import type { Command } from "../discord.ts";

export { UserError } from "../context.ts";
export type Context = Bot;

export interface CommandDef {
  data: SharedSlashCommand;
  /** Runs after the reply has been deferred (only the caller sees it). */
  run(i: Command, bot: Bot): Promise<void>;
}

export interface MenuCommandDef {
  data: ContextMenuCommandBuilder;
  run(i: MessageContextMenuCommandInteraction<"cached">, bot: Bot): Promise<void>;
}

export type Press = ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction | RoleSelectMenuInteraction;

/**
 * Handles buttons, forms and menus whose id starts with this name: "name:arg:arg".
 * It must answer within 3 seconds and must check the presser's rights itself: anyone who sees a button can press it.
 */
export type PressHandler = (i: Press, args: string[], bot: Bot) => Promise<void>;
