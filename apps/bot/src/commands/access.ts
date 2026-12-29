import { CAPABILITIES, capabilityNames, levelOf, neededLevel, type Access, type Capability } from "@ancile/core";
import { EmbedBuilder, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { logAccess, needAdmin } from "../access.ts";
import { BLUE } from "../alerts.ts";
import type { Bot } from "../context.ts";
import { UserError, type CommandDef } from "./types.ts";

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "level";

function findLevel(a: Access, name: string): number {
  const n = a.levels.findIndex((l) => l.name.toLowerCase() === name.trim().toLowerCase() || l.id === slug(name));
  if (n < 0) throw new UserError(`There is no level called ${name}. /access view lists them.`);
  return n;
}

/** Staff levels in words, lowest first, with what each may do. */
export function describeAccess(a: Access): string {
  if (!a.levels.length) return "No staff levels yet. Until there are, Discord's permissions alone decide.";
  const lines = a.levels.map((l, n) => {
    const can = capabilityNames.filter((c) => neededLevel(a, c) === n).map((c) => CAPABILITIES[c]);
    const roles = l.roleIds.map((r) => `<@&${r}>`).join(" ") || "no roles yet";
    return `**${n + 1}. ${l.name}** (${roles})${l.aiPerDay ? `, ${l.aiPerDay} requests a day` : ""}\n${can.length ? `From here: ${can.join(", ")}` : "Nothing new at this level"}`;
  });
  return [`Staff levels are **${a.enabled ? "on" : "off"}**. Each level can also do everything below it. The owner and administrators can always do everything.`, ...lines].join("\n\n");
}

const abilityChoices = capabilityNames.map((c) => ({ name: CAPABILITIES[c], value: c }));

export const accessCommands: CommandDef[] = [
  {
    data: new SlashCommandBuilder()
      .setName("access")
      .setDescription("Staff levels: which staff may use which parts of the bot")
      .setContexts(InteractionContextType.Guild)
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addSubcommand((s) => s.setName("view").setDescription("Show the levels and what each may do"))
      .addSubcommand((s) => s.setName("enabled").setDescription("Turn staff levels on or off").addBooleanOption((o) => o.setName("on").setDescription("On: staff need a level. Off: Discord permissions alone decide.").setRequired(true)))
      .addSubcommand((s) =>
        s.setName("level").setDescription("Make a level, or add a role to one. New levels go on top.")
          .addStringOption((o) => o.setName("name").setDescription("For example Helper, Mod, Senior mod").setRequired(true).setMaxLength(40))
          .addRoleOption((o) => o.setName("role").setDescription("A role whose members are at this level"))
          .addIntegerOption((o) => o.setName("requests_per_day").setDescription("Requests to the bot per person per day, 0 for no own limit").setMinValue(0).setMaxValue(1000)),
      )
      .addSubcommand((s) => s.setName("remove").setDescription("Delete a level").addStringOption((o) => o.setName("name").setDescription("Which level").setRequired(true)))
      .addSubcommand((s) => s.setName("unrole").setDescription("Take a role out of every level").addRoleOption((o) => o.setName("role").setDescription("Which role").setRequired(true)))
      .addSubcommand((s) => s.setName("order").setDescription("Put the levels in order, lowest first").addStringOption((o) => o.setName("names").setDescription("For example: Helper, Mod, Admin").setRequired(true)))
      .addSubcommand((s) =>
        s.setName("allow").setDescription("Set the lowest level that may use something")
          .addStringOption((o) => o.setName("ability").setDescription("What").setRequired(true).addChoices(...abilityChoices))
          .addStringOption((o) => o.setName("level").setDescription("Lowest level that may").setRequired(true)),
      ),
    async run(i, bot: Bot) {
      const sub = i.options.getSubcommand();
      const a = structuredClone(bot.store.settings(i.guildId).access);
      if (sub === "view") return void (await i.editReply({ embeds: [new EmbedBuilder().setTitle("Staff levels").setColor(BLUE).setDescription(describeAccess(a).slice(0, 4000))] }));
      needAdmin(i.member);
      let said: string;
      if (sub === "enabled") {
        const on = i.options.getBoolean("on", true);
        if (on && !a.levels.some((l) => l.roleIds.length)) throw new UserError("Make a level with a role first (/access level), or every staff member would lose access.");
        a.enabled = on;
        said = on ? "turned staff levels on" : "turned staff levels off";
      } else if (sub === "level") {
        const name = i.options.getString("name", true).trim();
        const role = i.options.getRole("role");
        const perDay = i.options.getInteger("requests_per_day");
        let n = a.levels.findIndex((l) => l.name.toLowerCase() === name.toLowerCase());
        if (n < 0) {
          if (a.levels.length >= 10) throw new UserError("At most 10 levels.");
          let id = slug(name);
          while (a.levels.some((l) => l.id === id)) id = `${id.slice(0, 20)}-${Math.floor(Math.random() * 1000)}`;
          a.levels.push({ id, name, roleIds: [], aiPerDay: 0 });
          n = a.levels.length - 1;
        }
        const level = a.levels[n]!;
        if (role) {
          if (role.id === i.guildId) throw new UserError("@everyone can't be a staff level.");
          for (const l of a.levels) l.roleIds = l.roleIds.filter((r) => r !== role.id);
          level.roleIds.push(role.id);
        }
        if (perDay !== null) level.aiPerDay = perDay;
        said = `set level ${level.name}${role ? `: <@&${role.id}>` : ""}${perDay !== null ? `, ${perDay || "no own"} requests a day` : ""}`;
      } else if (sub === "remove") {
        const n = findLevel(a, i.options.getString("name", true));
        const [gone] = a.levels.splice(n, 1);
        for (const c of capabilityNames) if (a.grants[c] === gone!.id) delete a.grants[c];
        if (!a.levels.length) a.enabled = false;
        said = `deleted level ${gone!.name}`;
      } else if (sub === "unrole") {
        const role = i.options.getRole("role", true);
        for (const l of a.levels) l.roleIds = l.roleIds.filter((r) => r !== role.id);
        said = `took <@&${role.id}> out of the staff levels`;
      } else if (sub === "order") {
        const names = i.options.getString("names", true).split(",").map((x) => x.trim()).filter(Boolean);
        const order = names.map((x) => findLevel(a, x));
        if (new Set(order).size !== a.levels.length) throw new UserError(`Name every level once: ${a.levels.map((l) => l.name).join(", ")}.`);
        a.levels = order.map((n) => a.levels[n]!);
        said = `put the levels in order: ${a.levels.map((l) => l.name).join(" < ")}`;
      } else {
        const cap = i.options.getString("ability", true) as Capability;
        const level = a.levels[findLevel(a, i.options.getString("level", true))]!;
        a.grants[cap] = level.id;
        said = `let ${level.name} and above use: ${CAPABILITIES[cap]}`;
      }
      // Nobody may lock themselves out of changing levels: that stays with owner and administrators anyway.
      const saved = bot.store.saveSettings(i.guildId, { access: a }).access;
      const mine = levelOf(saved, [...i.member.roles.cache.keys()]);
      await logAccess(bot, i.guild, `<@${i.user.id}> ${said}.`);
      await i.editReply({ content: `Done: ${said}.${saved.enabled && mine < 0 && i.guild.ownerId !== i.user.id && !i.member.permissions.has("Administrator") ? " You have no level yourself." : ""}`, embeds: [new EmbedBuilder().setColor(BLUE).setDescription(describeAccess(saved).slice(0, 4000))] });
    },
  },
];
