import { z } from "zod";

const optional = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === "" ? undefined : v), s);

const schema = z.object({
  DISCORD_TOKEN: z.string({ error: "is missing" }).min(1, "is missing"),
  GUILD_ID: optional(z.string().regex(/^\d{5,20}$/, "must be a server ID (numbers only)").optional()),
  /** Testing only: one bot whose messages are checked like a member's, on the GUILD_ID server alone. */
  TEST_MEMBER_ID: optional(z.string().regex(/^\d{5,20}$/, "must be a user ID (numbers only)").optional()),
  DATABASE_PATH: optional(z.string().default("./data/ancile.db")),
  /** Where the link and file inspector runs. Empty = links aren't followed and files aren't opened. */
  INSPECTOR_URL: optional(z.url().optional()),
  INSPECTOR_SECRET: optional(z.string().min(16, "must be at least 16 characters").optional()),
  AI_PROVIDER: optional(z.enum(["anthropic", "openai"], { error: "must be anthropic or openai" }).optional()),
  AI_BASE_URL: optional(z.url().optional()),
  AI_API_KEY: optional(z.string().default("")),
  AI_MODEL: optional(z.string().optional()),
  AI_OPERATOR_MODEL: optional(z.string().optional()),
  /** The operator can use another service than the judge. Each one left empty means the same as for the judge. */
  AI_OPERATOR_PROVIDER: optional(z.enum(["anthropic", "openai"], { error: "must be anthropic or openai" }).optional()),
  AI_OPERATOR_BASE_URL: optional(z.url().optional()),
  AI_OPERATOR_API_KEY: optional(z.string().optional()),
  /** Judges messages while the first service is at its limit or fails. Off unless a provider and a model are set. */
  AI_BACKUP_PROVIDER: optional(z.enum(["anthropic", "openai"], { error: "must be anthropic or openai" }).optional()),
  AI_BACKUP_BASE_URL: optional(z.url().optional()),
  AI_BACKUP_API_KEY: optional(z.string().default("")),
  AI_BACKUP_MODEL: optional(z.string().optional()),
  AI_VISION: optional(z.enum(["true", "false"], { error: "must be true or false" }).default("true")),
  OPENAI_MODERATION_KEY: optional(z.string().optional()),
  SCAM_LIST: optional(z.enum(["on", "off"], { error: "must be on or off" }).default("on")),
  /** The web dashboard's private connection. Off unless both are set. */
  DASHBOARD_PORT: optional(z.coerce.number().int().min(1).max(65535).optional()),
  DASHBOARD_HOST: optional(z.string().default("127.0.0.1")),
  DASHBOARD_SECRET: optional(z.string().min(32, "must be at least 32 characters").optional()),
  /** A fixed line under the bot's name. Empty = it turns through a few useful hints. */
  STATUS: optional(z.string().max(128, "must be 128 characters or fewer").optional()),
  SOURCE_URL: optional(z.url({ protocol: /^https?$/ }).default("https://github.com/VanshajR/ancile")),
});

export type Env = z.infer<typeof schema>;

/** Names the setting that is wrong, never its value. */
export function readEnv(source: Record<string, string | undefined>): Env {
  const r = schema.safeParse(source);
  if (r.success) return r.data;
  throw new Error(r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("\n"));
}
