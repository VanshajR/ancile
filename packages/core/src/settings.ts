import { z } from "zod";
import { accessSchema } from "./access.ts";

const snowflake = z.string().regex(/^\d{5,20}$/);
const channelId = snowflake.nullable();
export const sensitivity = z.enum(["low", "normal", "high"]);
export type Sensitivity = z.infer<typeof sensitivity>;

/** What the AI may do with one kind of problem. "suggest" only shows staff a card. */
export const aiMode = z.enum(["off", "suggest", "auto"]);
export type AiMode = z.infer<typeof aiMode>;

/** One server's settings. Every field has a default, so rows saved by an older version still load. */
export const settingsSchema = z.object({
  logChannelId: channelId.default(null),
  /** Alerts, reports and AI cards. Falls back to the log channel. */
  alertChannelId: channelId.default(null),
  /** Tell members by DM when they are warned, timed out, kicked or banned. */
  dmMembers: z.boolean().default(true),
  /** People and bots the owner trusts: they get a higher anti-nuke limit and may add bots. */
  trustedIds: z.array(snowflake).max(50).default([]),
  antinuke: z.object({ enabled: z.boolean().default(true), sensitivity: sensitivity.default("normal"), repair: z.boolean().default(true) }).prefault({}),
  raid: z.object({ enabled: z.boolean().default(true), sensitivity: sensitivity.default("normal"), action: z.enum(["kick", "ban", "timeout"]).default("kick") }).prefault({}),
  /** 0 = no minimum. */
  gate: z.object({ minAgeHours: z.number().int().min(0).max(8760).default(0), needAvatar: z.boolean().default(false) }).prefault({}),
  heat: z.object({ enabled: z.boolean().default(true), sensitivity: sensitivity.default("normal") }).prefault({}),
  backups: z.object({ enabled: z.boolean().default(true) }).prefault({}),
  verifyRoleId: channelId.default(null),
  automod: z
    .object({
      slurs: z.boolean().default(true),
      scams: z.boolean().default(true),
      invites: z.boolean().default(false),
      files: z.boolean().default(true),
      nsfw: z.boolean().default(false),
      /** Links are opened by the inspector and judged by where they end. */
      followLinks: z.boolean().default(true),
      allowDomains: z.array(z.string().max(253)).max(200).default([]),
      ignoreChannelIds: z.array(snowflake).max(100).default([]),
      ignoreRoleIds: z.array(snowflake).max(50).default([]),
    })
    .prefault({}),
  ai: z
    .object({
      mode: aiMode.default("suggest"),
      /** "suspicious" = only messages the fixed checks find odd, plus reports. */
      scan: z.enum(["reports", "suspicious", "all"]).default("suspicious"),
      rules: z.string().max(4000).default(""),
      maxTimeoutHours: z.number().int().min(1).max(672).default(24),
      dailyTokens: z.number().int().min(0).max(100_000_000).default(500_000),
      operator: z.boolean().default(true),
      /** The only roles it gives people when staff ask, such as a Muted role. Never one with staff permissions. */
      giveRoleIds: z.array(snowflake).max(25).default([]),
    })
    .prefault({}),
  access: accessSchema,
  welcome: z.object({ channelId: channelId.default(null), text: z.string().max(1500).default("") }).prefault({}),
});

export type Settings = z.infer<typeof settingsSchema>;
export const defaultSettings = (): Settings => settingsSchema.parse({});
