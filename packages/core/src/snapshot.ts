import { z } from "zod";

const id = z.string().regex(/^\d{5,20}$/);
const bits = z.string().regex(/^\d{1,20}$/);

/** A server's structure at one moment. Messages are not part of it. */
export const snapshotSchema = z.object({
  version: z.literal(1),
  server: z.object({
    name: z.string().max(100),
    verificationLevel: z.number().int(),
    contentFilter: z.number().int(),
    notifications: z.number().int(),
    systemChannelId: id.nullable(),
    afkChannelId: id.nullable(),
    afkTimeout: z.number().int(),
  }),
  roles: z
    .array(z.object({ id, name: z.string().max(100), color: z.number().int(), hoist: z.boolean(), mentionable: z.boolean(), permissions: bits, position: z.number().int(), managed: z.boolean() }))
    .max(500),
  channels: z
    .array(
      z.object({
        id,
        name: z.string().max(100),
        type: z.number().int(),
        parentId: id.nullable(),
        position: z.number().int(),
        topic: z.string().max(4096).nullable(),
        nsfw: z.boolean(),
        slowmode: z.number().int(),
        bitrate: z.number().int().nullable(),
        userLimit: z.number().int().nullable(),
        overwrites: z.array(z.object({ id, type: z.number().int().min(0).max(1), allow: bits, deny: bits })).max(1000),
      }),
    )
    .max(1000),
  emojis: z.array(z.object({ id, name: z.string().max(32), animated: z.boolean() })).max(1000),
  /** Which roles each member had. */
  members: z.record(id, z.array(id)),
});

export type Snapshot = z.infer<typeof snapshotSchema>;

export interface Change {
  what: "server" | "role" | "channel" | "emoji";
  how: "added" | "removed" | "changed";
  id: string;
  name: string;
  /** Which fields differ. */
  fields: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const tidy = (v: unknown) => (Array.isArray(v) ? [...v].sort((a, b) => String(a.id).localeCompare(String(b.id))) : v);

function fieldsOf(a: Record<string, unknown>, b: Record<string, unknown>, skip: string[]): string[] {
  return Object.keys(a).filter((k) => !skip.includes(k) && !same(tidy(a[k]), tidy(b[k])));
}

/** What happened between two snapshots. Positions are left out: one move shifts every neighbour. */
export function diffSnapshots(before: Snapshot, after: Snapshot): Change[] {
  const out: Change[] = [];
  const server = fieldsOf(before.server, after.server, []);
  if (server.length) out.push({ what: "server", how: "changed", id: "0", name: after.server.name, fields: server });
  const lists = [["role", before.roles, after.roles], ["channel", before.channels, after.channels], ["emoji", before.emojis, after.emojis]] as const;
  for (const [what, a, b] of lists) {
    const old = new Map<string, { id: string; name: string }>(a.map((x) => [x.id, x]));
    const now = new Map<string, { id: string; name: string }>(b.map((x) => [x.id, x]));
    for (const x of old.values()) if (!now.has(x.id)) out.push({ what, how: "removed", id: x.id, name: x.name, fields: [] });
    for (const x of now.values()) {
      const was = old.get(x.id);
      if (!was) out.push({ what, how: "added", id: x.id, name: x.name, fields: [] });
      else {
        const fields = fieldsOf({ ...was }, { ...x }, ["position"]);
        if (fields.length) out.push({ what, how: "changed", id: x.id, name: x.name, fields });
      }
    }
  }
  return out;
}

/** Things that were deleted and made again have new ids. This rewrites an old snapshot to use them. */
export function remapSnapshot(s: Snapshot, map: ReadonlyMap<string, string>): Snapshot {
  if (!map.size) return s;
  const to = (x: string): string => {
    let at = x;
    for (let i = 0; i < 50 && map.has(at); i++) at = map.get(at)!;
    return at;
  };
  const maybe = (x: string | null) => x && to(x);
  return {
    ...s,
    server: { ...s.server, systemChannelId: maybe(s.server.systemChannelId), afkChannelId: maybe(s.server.afkChannelId) },
    roles: s.roles.map((r) => ({ ...r, id: to(r.id) })),
    channels: s.channels.map((c) => ({ ...c, id: to(c.id), parentId: maybe(c.parentId), overwrites: c.overwrites.map((o) => ({ ...o, id: to(o.id) })) })),
    emojis: s.emojis.map((e) => ({ ...e, id: to(e.id) })),
    members: Object.fromEntries(Object.entries(s.members).map(([u, roles]) => [u, roles.map(to)])),
  };
}
