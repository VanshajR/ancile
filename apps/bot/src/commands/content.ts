import { judge, writeRule } from "@ancile/ai";
import { cleanDomain, customRuleSchema, ruleMatches, type CustomRule } from "@ancile/core";
import {
  AutoModerationActionType, AutoModerationRuleEventType, AutoModerationRuleTriggerType, EmbedBuilder, escapeMarkdown, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder,
  type Guild, type GuildMember, type GuildTextBasedChannel, type Message,
} from "discord.js";
import { BLUE } from "../alerts.ts";
import { confirm } from "../confirm.ts";
import { errorText } from "../context.ts";
import type { Command } from "../discord.ts";
import { inputOf, rulesOf } from "../look.ts";
import { checkGiveable, given } from "./security.ts";
import { exceptionsText } from "../tuning.ts";
import { UserError, type CommandDef, type Context } from "./types.ts";

const base = (name: string, about: string) =>
  new SlashCommandBuilder().setName(name).setDescription(about).setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
const onOff = (b: boolean) => (b ? "On" : "Off");
/** Server admins can open any command to any role, so each command checks for itself. */
const needManage = (i: Command) => {
  if (!i.memberPermissions.has(PermissionFlagsBits.ManageGuild)) throw new UserError("You need the Manage Server permission for that.");
};
const toggle = (list: string[], x: string) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

// --- /automod ---

function automodView(i: Command, bot: Context): EmbedBuilder {
  const a = bot.store.settings(i.guildId).automod;
  const inspector = bot.services.inspects ? "" : " (needs the inspector, which isn't set up)";
  return new EmbedBuilder().setTitle("Automod").setColor(BLUE).setDescription(
    [
      `**Slurs:** ${onOff(a.slurs)}`,
      `**Scam sites and look-alikes:** ${onOff(a.scams)}, ${bot.services.scams.size.toLocaleString("en")} known sites`,
      `**Invites to other servers:** ${onOff(a.invites)}`,
      `**Dangerous files:** ${onOff(a.files)}${a.files && !bot.services.inspects ? ", by name only: looking inside needs the inspector" : ""}`,
      `**Sexual pictures and GIFs outside adult channels:** ${onOff(a.nsfw)}${a.nsfw ? inspector : ""}`,
      `**Follow links to where they end:** ${onOff(a.followLinks)}${a.followLinks ? inspector : ""}`,
      `**Sites always allowed:** ${a.allowDomains.map((d) => `\`${d}\``).join(" ") || "none added"}`,
      `**Not checked:** ${[...a.ignoreChannelIds.map((c) => `<#${c}>`), ...a.ignoreRoleIds.map((r) => `<@&${r}>`)].join(" ") || "nothing"} (staff never are)`,
      ...(exceptionsText(bot.store.settings(i.guildId), ["slurs", "scams", "invites", "files", "nsfw", "links", "ai"]) ? [`**Off in single channels:** ${exceptionsText(bot.store.settings(i.guildId), ["slurs", "scams", "invites", "files", "nsfw", "links", "ai"])}`] : []),
      `**Own rules:** ${rulesOf(bot, i.guildId).length}, see /rule list`,
    ].join("\n").slice(0, 4000),
  );
}

const PREFIX = "Ancile: ";

/** Copies what Discord can do by itself into its own automod: that blocks a message before anyone sees it, even while the bot is off. */
export async function syncNative(bot: Context, guild: Guild): Promise<string[]> {
  const have = await guild.autoModerationRules.fetch();
  const said: string[] = [];
  const words = [...new Set(rulesOf(bot, guild.id).flatMap(({ rule: r }) =>
    r.match.kind === "words" && r.action === "delete" && !r.onlyChannels.length && !r.exceptChannels.length && !r.exceptRoles.length ? r.match.patterns.filter((p) => p.length <= 60 && !/.\*./.test(p)) : []))].slice(0, 1000);
  const block = [{ type: AutoModerationActionType.BlockMessage }];
  const put = async (name: string, trigger: AutoModerationRuleTriggerType, triggerMetadata: object | undefined, unique: boolean) => {
    const mine = have.find((r) => r.name === PREFIX + name);
    if (mine) {
      if (triggerMetadata) await mine.edit({ triggerMetadata });
      said.push(`"${PREFIX}${name}" updated.`);
      return;
    }
    if (unique && have.some((r) => r.triggerType === trigger)) return void said.push(`Discord's own ${name} rule already exists, so I left it alone.`);
    try {
      await guild.autoModerationRules.create({ name: PREFIX + name, eventType: AutoModerationRuleEventType.MessageSend, triggerType: trigger, ...(triggerMetadata && { triggerMetadata }), actions: block, enabled: true, reason: "Ancile: automod sync" });
      said.push(`"${PREFIX}${name}" added.`);
    } catch (e) {
      said.push(`"${PREFIX}${name}" couldn't be added: ${errorText(e).slice(0, 150)}`);
    }
  };
  if (words.length) await put("words", AutoModerationRuleTriggerType.Keyword, { keywordFilter: words }, false);
  else {
    const old = have.find((r) => r.name === `${PREFIX}words`);
    if (old) await old.delete("Ancile: no word rules left").then(() => said.push(`"${PREFIX}words" removed, because there are no word rules any more.`));
  }
  await put("spam", AutoModerationRuleTriggerType.Spam, undefined, true);
  await put("mentions", AutoModerationRuleTriggerType.MentionSpam, { mentionTotalLimit: 10, mentionRaidProtectionEnabled: true }, true);
  return said;
}

const automod: CommandDef = {
  data: base("automod", "Messages, links and files that are removed by themselves")
    .addSubcommand((s) => s.setName("view").setDescription("Show the automod settings"))
    .addSubcommand((s) =>
      s.setName("set").setDescription("Switch checks on or off")
        .addBooleanOption((o) => o.setName("slurs").setDescription("Remove slurs, disguised spellings included"))
        .addBooleanOption((o) => o.setName("scams").setDescription("Remove known scam sites and look-alikes, and time the sender out"))
        .addBooleanOption((o) => o.setName("invites").setDescription("Remove invites to other servers"))
        .addBooleanOption((o) => o.setName("files").setDescription("Remove programs and disguised files"))
        .addBooleanOption((o) => o.setName("nsfw").setDescription("Remove sexual pictures and GIFs outside adult channels"))
        .addBooleanOption((o) => o.setName("follow_links").setDescription("Open links and judge them by where they end")))
    .addSubcommand((s) => s.setName("allow").setDescription("Add or remove a site that is always fine").addStringOption((o) => o.setName("site").setDescription("For example example.com").setMaxLength(253).setRequired(true)))
    .addSubcommand((s) =>
      s.setName("ignore").setDescription("Add or remove a channel or role that isn't checked")
        .addChannelOption((o) => o.setName("channel").setDescription("A channel"))
        .addRoleOption((o) => o.setName("role").setDescription("A role")))
    .addSubcommand((s) => s.setName("sync").setDescription("Copy word rules, spam and mention limits into Discord's own automod")) as SlashCommandBuilder,
  async run(i, bot) {
    needManage(i);
    const sub = i.options.getSubcommand();
    const a = bot.store.settings(i.guildId).automod;
    if (sub === "sync") return void (await i.editReply((await syncNative(bot, i.guild)).join("\n") || "Nothing to copy."));
    if (sub === "set") bot.store.saveSettings(i.guildId, { automod: given(i, { slurs: "slurs", scams: "scams", invites: "invites", files: "files", nsfw: "nsfw", follow_links: "followLinks" }) });
    if (sub === "allow") {
      const site = cleanDomain(i.options.getString("site", true));
      if (!site) throw new UserError("That doesn't look like a site. Write it like example.com.");
      const allowDomains = toggle(a.allowDomains, site);
      if (allowDomains.length > 200) throw new UserError("At most 200 sites.");
      bot.store.saveSettings(i.guildId, { automod: { allowDomains } });
    }
    if (sub === "ignore") {
      const c = i.options.getChannel("channel");
      const r = i.options.getRole("role");
      if (!c && !r) throw new UserError("Pick a channel or a role.");
      if (r?.id === i.guildId) throw new UserError("That would switch automod off for everybody. Use /automod set instead.");
      const next = { ignoreChannelIds: c ? toggle(a.ignoreChannelIds, c.id) : a.ignoreChannelIds, ignoreRoleIds: r ? toggle(a.ignoreRoleIds, r.id) : a.ignoreRoleIds };
      if (next.ignoreChannelIds.length > 100 || next.ignoreRoleIds.length > 50) throw new UserError("That list is full.");
      bot.store.saveSettings(i.guildId, { automod: next });
    }
    await i.editReply({ embeds: [automodView(i, bot)] });
  },
};

// --- /rule ---

const ACTION = { delete: "remove the message", timeout: "remove the message and time out for an hour", report: "only tell staff" };

export function describeRule(r: CustomRule): string {
  const m = r.match;
  const list = (x: string[]) => clip(x.map((y) => `\`${y.replaceAll("`", "'")}\``).join(" "), 500);
  const what = {
    words: () => `Messages with ${list((m as { patterns: string[] }).patterns)}`,
    domains: () => { const d = m as { domains: string[]; only: boolean }; return d.only ? `Links to any site except ${list(d.domains)}` : `Links to ${list(d.domains)}`; },
    files: () => { const f = m as { extensions: string[] }; return f.extensions.length ? `Files ending in ${list(f.extensions)}` : "Any file"; },
    invites: () => "Invites to Discord servers",
    ai: () => `Read by AI: ${escapeMarkdown((m as { policy: string }).policy)}`,
  }[m.kind]();
  const where = [r.onlyChannels.length && `only in ${r.onlyChannels.map((c) => `<#${c}>`).join(" ")}`, r.exceptChannels.length && `not in ${r.exceptChannels.map((c) => `<#${c}>`).join(" ")}`, r.exceptRoles.length && `not for ${r.exceptRoles.map((x) => `<@&${x}>`).join(" ")}`].filter(Boolean).join(", ");
  return `${what}${where ? `, ${where}` : ""}. Then ${ACTION[r.action]}.`;
}

/** Tries a rule on recent messages, so staff see what it would have hit before it is switched on. */
export async function tryRule(guild: Guild, asker: GuildMember, rule: CustomRule): Promise<{ read: number; hits: Message<true>[] }> {
  const usable = [...guild.channels.cache.values()].filter((c): c is GuildTextBasedChannel => c.isTextBased() && Boolean(c.lastMessageId) && Boolean(c.permissionsFor(asker)?.has(["ViewChannel", "ReadMessageHistory"])) && Boolean(c.permissionsFor(guild.members.me!)?.has(["ViewChannel", "ReadMessageHistory"])));
  const recent = usable.filter((c) => !rule.onlyChannels.length || rule.onlyChannels.includes(c.id)).sort((a, b) => (BigInt(b.lastMessageId!) > BigInt(a.lastMessageId!) ? 1 : -1)).slice(0, 8);
  const pages = await Promise.all(recent.map((c) => c.messages.fetch({ limit: 100, cache: false }).catch(() => null)));
  const all = pages.flatMap((p) => (p ? [...p.values()] : [])).filter((m) => !m.author.bot) as Message<true>[];
  return { read: all.length, hits: all.filter((m) => ruleMatches(rule, inputOf(m))) };
}

async function propose(i: Command, bot: Context, rule: CustomRule): Promise<void> {
  if (rulesOf(bot, i.guildId).length >= 100) throw new UserError("At most 100 rules. Delete one first.");
  const e = new EmbedBuilder().setTitle(`New rule: ${clip(rule.name, 80)}`).setColor(BLUE).setDescription(describeRule(rule));
  if (rule.match.kind === "ai") {
    const s = bot.store.settings(i.guildId).ai;
    e.addFields({ name: "Good to know", value: `Every message this covers is sent to the AI and counts towards the daily limit.${s.mode === "off" || s.scan === "reports" ? "\n**It won't run yet:** switch AI reading on with /ai mode and /ai scan." : ""}${s.mode === "suggest" ? "\nThe AI is in suggest mode, so staff get a card and nothing is removed by itself." : ""}` });
  } else {
    const t = await tryRule(i.guild, i.member, rule);
    const sample = t.hits.slice(0, 5).map((m) => `<@${m.author.id}> in <#${m.channelId}>: ${escapeMarkdown(clip(m.content || "(file)", 100)).replaceAll("\n", " ")}`).join("\n");
    e.addFields({ name: `Tried on the last ${t.read} messages`, value: t.hits.length ? `It would have hit ${t.hits.length}:\n${clip(sample, 900)}` : "It would have hit none." });
  }
  if (!(await confirm(i, { embeds: [e] }, "Switch it on", false))) return;
  const id = bot.store.addRule(i.guildId, rule, i.user.id);
  await i.editReply({ content: `Rule ${id} is on. It doesn't apply to staff.`, embeds: [], components: [] });
}

const rule: CommandDef = {
  data: base("rule", "Your own automod rules")
    .addSubcommand((s) => s.setName("add").setDescription("Say in your own words what should not be allowed").addStringOption((o) => o.setName("wish").setDescription("For example: no links to other shops in #trade, except for @Seller").setMinLength(5).setMaxLength(1000).setRequired(true)))
    .addSubcommand((s) =>
      s.setName("words").setDescription("Block words, without using AI")
        .addStringOption((o) => o.setName("words").setDescription("Separate with commas. * stands for any letters: *coin*").setMaxLength(2000).setRequired(true))
        .addStringOption((o) => o.setName("name").setDescription("Shown to people whose message is removed").setMaxLength(80))
        .addStringOption((o) => o.setName("action").setDescription("What happens").addChoices({ name: "Remove", value: "delete" }, { name: "Remove and time out for an hour", value: "timeout" }, { name: "Only tell staff", value: "report" })))
    .addSubcommand((s) => s.setName("list").setDescription("Show the rules"))
    .addSubcommand((s) => s.setName("delete").setDescription("Delete a rule").addIntegerOption((o) => o.setName("id").setDescription("The number shown in /rule list").setMinValue(1).setRequired(true)))
    .addSubcommand((s) => s.setName("test").setDescription("See which rules a text would break").addStringOption((o) => o.setName("text").setDescription("The text").setMaxLength(2000).setRequired(true))) as SlashCommandBuilder,
  async run(i, bot) {
    needManage(i);
    const sub = i.options.getSubcommand();
    if (sub === "list") {
      const lines = rulesOf(bot, i.guildId).map(({ id, rule: r }) => `**${id}. ${escapeMarkdown(r.name)}**: ${clip(describeRule(r), 220)}`);
      return void (await i.editReply(clip(lines.join("\n"), 1950) || "No rules yet. Add one with /rule add or /rule words."));
    }
    if (sub === "delete") {
      const id = i.options.getInteger("id", true);
      if (!bot.store.deleteRule(i.guildId, id)) throw new UserError(`There is no rule ${id}.`);
      return void (await i.editReply(`Rule ${id} deleted.`));
    }
    if (sub === "test") {
      const input = { content: i.options.getString("text", true), channelId: i.channelId, parentId: null, roleIds: [], fileNames: [] };
      const hits = rulesOf(bot, i.guildId).filter(({ rule: r }) => ruleMatches(r, input));
      return void (await i.editReply(hits.length ? `Here it would break: ${hits.map(({ id, rule: r }) => `${id}. ${escapeMarkdown(r.name)}`).join(", ")}` : "Here it breaks none of your rules. Rules read by AI aren't part of this test; use /ai test for those."));
    }
    if (sub === "words") {
      const patterns = i.options.getString("words", true).split(",").map((w) => w.trim()).filter(Boolean);
      const r = customRuleSchema.safeParse({ name: i.options.getString("name") ?? "Blocked word", match: { kind: "words", patterns }, action: i.options.getString("action") ?? "delete" });
      if (!r.success) throw new UserError("Each word needs 2 to 80 characters with at least one letter or digit, and there can be 100 at most.");
      return propose(i, bot, r.data);
    }
    const p = bot.services.operator;
    if (!p) throw new UserError("This needs an AI model, and none is set up. /rule words works without one.");
    if (!bot.services.hasBudget(i.guildId)) throw new UserError("Today's AI budget for this server is used up. /rule words works without AI.");
    const places = {
      channels: i.guild.channels.cache.filter((c) => !c.isThread() && c.permissionsFor(i.member)?.has("ViewChannel")).map((c) => ({ id: c.id, name: c.name })),
      roles: i.guild.roles.cache.filter((r) => r.id !== i.guildId).map((r) => ({ id: r.id, name: r.name })),
    };
    const out = await bot.services.ask(i.guildId, () => writeRule(p, i.options.getString("wish", true), places));
    if (!out) throw new UserError("The AI gave no usable answer. Try again, or say it differently.");
    if ("problem" in out.result) throw new UserError(out.result.problem);
    await propose(i, bot, out.result.rule);
  },
};

// --- /ai ---

const MODE = { off: "Off", suggest: "Suggest: staff get a card and decide", auto: "Automatic: clear cases are removed, the rest goes to staff" };
const SCAN = { reports: "Only reported messages", suspicious: "Reports and messages the fixed checks find odd", all: "Every message" };

function aiView(i: Command, bot: Context): EmbedBuilder {
  const s = bot.store.settings(i.guildId).ai;
  const p = bot.services.judge;
  return new EmbedBuilder().setTitle("AI").setColor(BLUE).addFields(
    { name: "Model", value: p ? `${bot.env.AI_MODEL}${bot.env.AI_PROVIDER === "openai" && bot.env.AI_BASE_URL ? ` at ${new URL(bot.env.AI_BASE_URL).host}` : ` (${bot.env.AI_PROVIDER})`}` : "None set up. Whoever runs this bot can add one in its .env file." },
    { name: "Mode", value: MODE[s.mode] }, { name: "Reads", value: SCAN[s.scan] },
    { name: "Does what staff ask when tagged", value: onOff(s.operator) },
    { name: "Roles it may give", value: s.giveRoleIds.length ? s.giveRoleIds.map((r) => `<@&${r}>`).join(" ") : "None. It gives no roles when staff ask. Add one, such as a Muted role, with /ai roles." },
    { name: "Limits", value: `Timeouts up to ${s.maxTimeoutHours} hours. ${bot.store.tokensToday(i.guildId).toLocaleString("en")} of ${s.dailyTokens.toLocaleString("en")} tokens used today.` },
    { name: "Your rules", value: s.rules ? clip(escapeMarkdown(s.rules), 1000) : "None written. The AI then only goes by common sense: scams, hate, harassment, threats, sexual content and gore." },
  ).setFooter({ text: "The AI can never kick or ban. Threats, self-harm and anything about minors always go to people." });
}

const ai: CommandDef = {
  data: base("ai", "What the AI may read and do")
    .addSubcommand((s) => s.setName("view").setDescription("Show the AI settings"))
    .addSubcommand((s) => s.setName("mode").setDescription("How far it may go").addStringOption((o) => o.setName("mode").setDescription("Start with suggest and see if you agree with it").setRequired(true).addChoices({ name: "Off", value: "off" }, { name: "Suggest: staff decide", value: "suggest" }, { name: "Automatic: removes clear cases", value: "auto" })))
    .addSubcommand((s) => s.setName("scan").setDescription("Which messages it reads").addStringOption((o) => o.setName("messages").setDescription("Every message costs the most").setRequired(true).addChoices({ name: "Only reported ones", value: "reports" }, { name: "Reported and suspicious ones", value: "suspicious" }, { name: "Every message", value: "all" })))
    .addSubcommand((s) => s.setName("rules").setDescription("Your server's rules in plain words, for the AI to go by").addStringOption((o) => o.setName("text").setDescription("Write none to clear them").setMaxLength(4000).setRequired(true)))
    .addSubcommand((s) =>
      s.setName("limits").setDescription("Limits for automatic action and cost")
        .addIntegerOption((o) => o.setName("max_timeout_hours").setDescription("Longest timeout it may lead to").setMinValue(1).setMaxValue(672))
        .addIntegerOption((o) => o.setName("daily_tokens").setDescription("Tokens per day. 0 = the AI does nothing").setMinValue(0).setMaxValue(100_000_000)))
    .addSubcommand((s) => s.setName("operator").setDescription("Whether staff can tag the bot and say what they want").addBooleanOption((o) => o.setName("enabled").setDescription("On or off").setRequired(true)))
    .addSubcommand((s) => s.setName("roles").setDescription("Add or remove a role it may give when staff ask, such as a Muted role").addRoleOption((o) => o.setName("role").setDescription("Roles with staff permissions can't be added").setRequired(true)))
    .addSubcommand((s) => s.setName("test").setDescription("See what the AI thinks of a text. Nothing happens to anyone.").addStringOption((o) => o.setName("text").setDescription("The text").setMaxLength(2000).setRequired(true))) as SlashCommandBuilder,
  async run(i, bot) {
    needManage(i);
    const sub = i.options.getSubcommand();
    const save = (change: object) => bot.store.saveSettings(i.guildId, { ai: change });
    if (sub === "mode") save({ mode: i.options.getString("mode", true) });
    if (sub === "scan") save({ scan: i.options.getString("messages", true) });
    if (sub === "rules") save({ rules: /^\s*none\s*$/i.test(i.options.getString("text", true)) ? "" : i.options.getString("text", true).trim() });
    if (sub === "limits") save(given(i, { max_timeout_hours: "maxTimeoutHours", daily_tokens: "dailyTokens" }));
    if (sub === "operator") save({ operator: i.options.getBoolean("enabled", true) });
    if (sub === "roles") {
      const list = bot.store.settings(i.guildId).ai.giveRoleIds;
      const role = i.guild.roles.cache.get(i.options.getRole("role", true).id);
      // Taking one off always works; adding one is checked like a role menu item.
      if (!list.includes(role?.id ?? "")) checkGiveable(i, role);
      const next = toggle(list, role!.id);
      if (next.length > 25) throw new UserError("That list is full.");
      save({ giveRoleIds: next });
    }
    if (sub === "test") {
      const p = bot.services.judge;
      if (!p) throw new UserError("No AI model is set up.");
      const r = await bot.services.ask(i.guildId, () => judge(p, {
        rules: bot.store.settings(i.guildId).ai.rules,
        policies: rulesOf(bot, i.guildId).flatMap(({ rule: x }) => (x.match.kind === "ai" ? [{ name: x.name, policy: x.match.policy }] : [])),
        examples: bot.store.examples(i.guildId), channel: { name: "general", adult: false }, before: [], message: { author: "someone", text: i.options.getString("text", true) }, facts: [], images: [], report: null,
      }));
      if (!r) throw new UserError("No answer. Either today's limit is used up or the AI service failed; the bot's console says which.");
      const v = r.verdict;
      return void (await i.editReply(`**${{ yes: "Breaks the rules", no: "Looks fine", unsure: "Not sure, staff would decide" }[v.breaks]}** (${v.category.replace("_", " ")}, ${v.severity})\n${escapeMarkdown(v.why)}\n-# ${r.tokens} tokens`));
    }
    await i.editReply({ embeds: [aiView(i, bot)] });
  },
};

export const contentCommands: CommandDef[] = [automod, rule, ai];
