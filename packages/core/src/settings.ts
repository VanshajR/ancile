import { z } from "zod";

const channelId = z.string().regex(/^\d{5,20}$/).nullable();

/** One server's settings. Every field has a default, so rows saved by an older version still load. */
export const settingsSchema = z.object({
  logChannelId: channelId.default(null),
  /** Tell members by DM when they are warned, timed out, kicked or banned. */
  dmMembers: z.boolean().default(true),
});

export type Settings = z.infer<typeof settingsSchema>;
