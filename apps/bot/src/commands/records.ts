import { has } from "@ancile/core";
import { escapeMarkdown, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, time, TimestampStyles } from "discord.js";
import { confirm } from "../confirm.ts";
import { caseEmbed, caseTitle, factsOf, type Evidence } from "../discord.ts";
import { UserError, type CommandDef } from "./types.ts";

const short = (s: string, max: number) => escapeMarkdown(s.length > max ? `${s.slice(0, max - 3)}...` : s).replaceAll("\n", " ");
const ago = (ms: number) => time(Math.floor(ms / 1000), TimestampStyles.RelativeTime);
const base = (name: string, description: string) =>
  new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers);

export const recordCommands: CommandDef[] = [
  {
    data: base("case", "Look up what staff have done")
      .addSubcommand((s) => s.setName("view").setDescription("Show one case").addIntegerOption((o) => o.setName("number").setDescription("Case number").setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName("list").setDescription("A person's latest cases").addUserOption((o) => o.setName("user").setDescription("Who").setRequired(true)))
      .addSubcommand((s) =>
        s.setName("reason").setDescription("Change the reason of a case")
          .addIntegerOption((o) => o.setName("number").setDescription("Case number").setMinValue(1).setRequired(true))
          .addStringOption((o) => o.setName("reason").setDescription("The new reason").setMaxLength(400).setRequired(true)),
      )
      .addSubcommand((s) => s.setName("erase").setDescription("Administrators: delete everything kept about a person").addUserOption((o) => o.setName("user").setDescription("Who").setRequired(true))),
    async run(i, { store }) {
      const sub = i.options.getSubcommand();
      if (sub === "erase") {
        if (!has(factsOf(i.member), "Administrator")) throw new UserError("You need the Administrator permission for that.");
        const user = i.options.getUser("user", true);
        if (!(await confirm(i, { content: `This deletes the cases, notes and reports about <@${user.id}> for good. Bans and timeouts stay as they are.` }, "Delete"))) return;
        store.eraseUser(i.guildId, user.id);
        return void (await i.editReply({ content: `Everything about <@${user.id}> was deleted. Backups still list which roles they had, until those backups are replaced.`, components: [] }));
      }
      if (sub === "list") {
        const user = i.options.getUser("user", true);
        const { total, cases } = store.casesFor(i.guildId, user.id);
        if (!total) return void (await i.editReply(`<@${user.id}> has no cases.`));
        const lines = cases.map((c) => `**#${c.number}** ${caseTitle(c)}${c.status === "done" ? "" : ` (${c.status === "failed" ? "failed" : "not confirmed"})`} ${ago(c.createdAt)}: ${short(c.reason, 90)}`);
        return void (await i.editReply(`<@${user.id}> has ${total} case${total === 1 ? "" : "s"}${total > cases.length ? `, latest ${cases.length}` : ""}:\n${lines.join("\n")}`));
      }
      const number = i.options.getInteger("number", true);
      const c = store.case(i.guildId, number);
      if (!c) throw new UserError(`There is no case #${number}.`);
      if (sub === "reason") {
        if (c.staffId !== i.user.id && !has(factsOf(i.member), "ManageGuild")) throw new UserError("Only the person who made this case, or someone with Manage Server, can change its reason.");
        store.setReason(i.guildId, number, i.options.getString("reason", true).trim());
      }
      await i.editReply({ embeds: [caseEmbed(store.case(i.guildId, number)!, store.evidence<Evidence>(i.guildId, number))] });
    },
  },
  {
    data: base("note", "Private staff notes about a person")
      .addSubcommand((s) =>
        s.setName("add").setDescription("Write a note. The person isn't told.")
          .addUserOption((o) => o.setName("user").setDescription("Who").setRequired(true))
          .addStringOption((o) => o.setName("text").setDescription("The note").setMaxLength(1000).setRequired(true)),
      )
      .addSubcommand((s) => s.setName("list").setDescription("Read the latest notes").addUserOption((o) => o.setName("user").setDescription("Who").setRequired(true)))
      .addSubcommand((s) => s.setName("delete").setDescription("Delete a note").addIntegerOption((o) => o.setName("id").setDescription("The number shown in /note list").setMinValue(1).setRequired(true))),
    async run(i, { store }) {
      const sub = i.options.getSubcommand();
      if (sub === "delete") {
        const id = i.options.getInteger("id", true);
        if (!store.deleteNote(i.guildId, id)) throw new UserError(`There is no note ${id}.`);
        return void (await i.editReply(`Note ${id} deleted.`));
      }
      const user = i.options.getUser("user", true);
      if (sub === "add") {
        const id = store.addNote(i.guildId, user.id, i.user.id, i.options.getString("text", true).trim());
        return void (await i.editReply(`Note ${id} saved for <@${user.id}>.`));
      }
      const notes = store.notes(i.guildId, user.id, 8);
      await i.editReply(notes.length ? notes.map((n) => `**${n.id}** by <@${n.staffId}> ${ago(n.createdAt)}: ${short(n.text, 150)}`).join("\n") : `No notes about <@${user.id}>.`);
    },
  },
];
