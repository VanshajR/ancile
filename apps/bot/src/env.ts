import { z } from "zod";

const optional = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === "" ? undefined : v), s);

const schema = z.object({
  DISCORD_TOKEN: z.string({ error: "is missing" }).min(1, "is missing"),
  GUILD_ID: optional(z.string().regex(/^\d{5,20}$/, "must be a server ID (numbers only)").optional()),
  DATABASE_PATH: optional(z.string().default("./data/ancile.db")),
  SOURCE_URL: optional(z.url({ protocol: /^https?$/ }).default("https://github.com/VanshajR/ancile")),
});

export type Env = z.infer<typeof schema>;

/** Names the setting that is wrong, never its value. */
export function readEnv(source: Record<string, string | undefined>): Env {
  const r = schema.safeParse(source);
  if (r.success) return r.data;
  throw new Error(r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("\n"));
}
