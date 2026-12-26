import type { Store } from "@ancile/db";
import type { SharedSlashCommand } from "discord.js";
import type { Command } from "../discord.ts";

export interface Context {
  store: Store;
  sourceUrl: string;
}

export interface CommandDef {
  data: SharedSlashCommand;
  run(i: Command, ctx: Context): Promise<void>;
}

/** Thrown for a mistake the person can fix. Its message is shown to them. */
export class UserError extends Error {}
