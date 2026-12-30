import type { Step } from "@ancile/ai";
import type { PermissionName } from "@ancile/core";

// Using something in the same plan that makes it: "new:red" is the role or channel called red that an earlier step creates.
// The real id is filled in when that step is done, and the rights for the next step are then checked on the real thing.

const REF = /^new:(.{1,100})$/;
const CHANNELS = new Set(["channel", "parent", "to"]);
const ROLES = new Set(["role", "only", "writers", "roleId", "needRoleId", "above"]);
const MAKES: Record<string, "channel" | "role"> = { create_channel: "channel", create_role: "role" };

/** Steps that may use new things, with what they need in Discord whatever the thing is. So a plan that can't finish isn't started. */
const MAY_USE: Record<string, PermissionName[]> = {
  create_channel: ["ManageChannels"], edit_channel: ["ManageChannels"], channel_access: ["ManageRoles"], send_message: ["ManageMessages"], create_poll: ["ManageMessages"],
  role_menu: ["ManageRoles"], edit_role: ["ManageRoles"], role_permissions: ["ManageRoles"], create_invite: ["CreateInstantInvite"], voice_move: ["MoveMembers"],
};

type Kind = "channel" | "role";
const plain = (s: string) => s.toLowerCase().replace(/^[#@]/, "").replace(/[\s_-]+/g, "-");
const key = (kind: Kind, name: string) => `${kind}:${plain(name)}`;

/** Copies the arguments, with every "new:..." run through `swap`. */
function walk(x: unknown, at: string, swap: (kind: Kind | null, name: string) => string): unknown {
  if (typeof x === "string") {
    const name = REF.exec(x)?.[1];
    const kind = CHANNELS.has(at) ? "channel" : ROLES.has(at) ? "role" : null;
    // In free text, "new:" is just text.
    return name && (kind || at === "users" || at === "user") ? swap(kind, name) : x;
  }
  if (Array.isArray(x)) return x.map((y) => walk(y, at, swap));
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v, k, swap)]));
  return x;
}

export function usesNew(s: Step): boolean {
  let any = false;
  walk(s.args, "", (_k, n) => ((any = true), n));
  return any;
}
export const needsForNew = (s: Step): PermissionName[] => MAY_USE[s.name] ?? [];

/** What is wrong with how a plan uses new things, for the model to put right. */
export function newTrouble(steps: Step[]): string[] {
  const out: string[] = [];
  const made = new Map<string, number>();
  for (const s of steps) {
    walk(s.args, "", (kind, name) => {
      if (!kind || !Object.hasOwn(MAY_USE, s.name)) out.push(`${s.name} can't use "new:${name}".`);
      else if (!made.has(key(kind, name))) out.push(`${s.name} uses "new:${name}", but no earlier step makes a ${kind} with that name.`);
      else if (made.get(key(kind, name))! > 1) out.push(`Two steps make a ${kind} called ${name}, so "new:${name}" is unclear.`);
      return name;
    });
    const kind = MAKES[s.name];
    if (kind) {
      const k = key(kind, (s.args as { name: string }).name);
      made.set(k, (made.get(k) ?? 0) + 1);
    }
  }
  return [...new Set(out)];
}

/** Ids of what a plan has made so far. */
export class Made {
  readonly #ids = new Map<string, string>();
  add(s: Step, id: string | undefined): void {
    const kind = MAKES[s.name];
    if (kind && id) this.#ids.set(key(kind, (s.args as { name: string }).name), id);
  }
  fill(s: Step): Step {
    return { name: s.name, args: walk(s.args, "", (kind, name) => (kind && this.#ids.get(key(kind, name))) || `new:${name}`) };
  }
}

/** For previews: a thing that doesn't exist yet can't be mentioned. */
export const showNew = (text: string): string => text.replace(/<@&new:([^>]+)>/g, "**@$1** (new)").replace(/`new:([^`]+)`/g, "**#$1** (new)");
