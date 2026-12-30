import { accessCommands } from "./access.ts";
import { channelCommands } from "./channels.ts";
import { communityCommands } from "./community.ts";
import { contentCommands } from "./content.ts";
import { memberCommands } from "./members.ts";
import { recordCommands } from "./records.ts";
import { securityCommands } from "./security.ts";
import { serverCommands } from "./server.ts";
import { stealCommand } from "./steal.ts";
import type { CommandDef } from "./types.ts";

export { menuCommands } from "./community.ts";

export const commands = new Map<string, CommandDef>(
  [...memberCommands, ...channelCommands, ...recordCommands, ...serverCommands, ...securityCommands, ...contentCommands, ...communityCommands, ...accessCommands, stealCommand].map((c) => [c.data.name, c]),
);
