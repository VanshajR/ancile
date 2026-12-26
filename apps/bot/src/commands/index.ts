import { channelCommands } from "./channels.ts";
import { memberCommands } from "./members.ts";
import { recordCommands } from "./records.ts";
import { serverCommands } from "./server.ts";
import type { CommandDef } from "./types.ts";

export const commands = new Map<string, CommandDef>(
  [...memberCommands, ...channelCommands, ...recordCommands, ...serverCommands].map((c) => [c.data.name, c]),
);
