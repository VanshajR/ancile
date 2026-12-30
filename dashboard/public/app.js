// Ancile dashboard. Plain modules, no build step. Everything from Discord is set as text, never as HTML.

const app = document.getElementById("app");
const who = document.getElementById("who");

/** Makes an element. Strings and numbers become text nodes. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (v === true) {
      // As an attribute too, so a checked box or chosen option stays so when it is placed in the page.
      el.setAttribute(k, "");
      if (k in el) el[k] = true;
    } else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

async function api(path, o = {}) {
  const res = await fetch(`/api${path}`, { ...o, headers: { "content-type": "application/json" }, credentials: "same-origin" });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) throw Object.assign(new Error(body.error || "Please sign in."), { signin: true });
  if (!res.ok) throw new Error(body.error || "Something went wrong.");
  return body;
}

/** Puts a view in the page's column. */
const show = (...kids) => app.replaceChildren(h("div", { class: "inner page" }, ...kids));
const shield = (cls) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 640 840");
  svg.setAttribute("aria-hidden", "true");
  if (cls) svg.setAttribute("class", cls);
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#shield");
  use.setAttribute("width", "640");
  use.setAttribute("height", "840");
  svg.append(use);
  return svg;
};

const initials = (name) => name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const avatar = (g) => h("div", { class: "avatar" }, g.icon ? h("img", { src: g.icon, alt: "" }) : initials(g.name));
const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
};

// ---------- Signed out ----------

function signedOut(reason) {
  who.replaceChildren();
  document.title = "Ancile dashboard";
  const why = { expired: "That sign-in took too long. Please try again.", discord: "Discord didn't let the sign-in through. Please try again." }[reason];
  app.replaceChildren(h("div", { class: "inner" },
    h("section", { class: "poster" },
      h("div", {},
        h("h1", {}, "Run Ancile from one page"),
        h("p", {}, "Settings, staff levels and the case log for every server where you're staff. Sign in with Discord to see them."),
        why ? h("p", { class: "note" }, why) : null,
        h("a", { class: "btn primary", href: "/auth/login" }, "Sign in with Discord"),
        h("p", { class: "legend" }, "The ancile was a shield that fell from the sky over Rome. Eleven copies were made so the real one could not be stolen."),
      ),
      h("div", { class: "art shields", role: "img", "aria-label": "Twelve shields, one of them red" }, Array.from({ length: 12 }, (_, i) => shield(i === 6 ? "real" : ""))),
    ),
    h("section", { class: "does" }, h("ul", {},
      h("li", {}, h("b", {}, "Security"), "Anti-nuke, anti-raid, spam and hacked accounts, backups."),
      h("li", {}, h("b", {}, "Automod and AI"), "What is removed, what the AI may read, and your own rules."),
      h("li", {}, h("b", {}, "Staff levels"), "Which staff may use which parts of the bot, and how often they may ask it."),
      h("li", {}, h("b", {}, "Cases"), "Everything staff and Ancile did, newest first."),
    )),
  ));
}

function header(me) {
  const pic = me.avatar ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=64` : "https://cdn.discordapp.com/embed/avatars/0.png";
  who.replaceChildren(
    h("img", { src: pic, alt: "" }),
    h("span", {}, me.name),
    h("form", { method: "post", action: "/auth/logout" }, h("button", { class: "btn small", type: "submit" }, "Sign out")),
  );
}

// ---------- Server list ----------

async function servers() {
  show(h("p", { class: "muted" }, "Loading your servers…"));
  const list = await api("/guilds");
  document.title = "Ancile dashboard";
  if (!list.length) {
    show(h("h2", {}, "No servers yet"), h("p", { class: "lead" }, "Ancile isn't in any server where you're staff. Add it to a server, or ask the owner to give your role a staff level."));
    return;
  }
  show(
    h("h2", {}, list.length === 1 ? "One server" : `${list.length} servers`),
    h("p", { class: "lead" }, "Servers that have Ancile and where you're staff."),
    h("div", { class: "list" }, list.map((g) =>
      h("a", { class: "row", href: `#/${g.id}` }, avatar(g),
        h("div", {}, h("b", {}, g.name), h("small", {}, g.edit.length ? `You can change ${g.edit.length === 5 ? "everything" : `${g.edit.length} of 5 parts`}${g.cases ? " and read cases" : ""}` : "You can read cases")),
        h("span", { class: "go" }, "Open")))),
  );
}

// ---------- One server ----------

const SECTION_ORDER = ["overview", "general", "security", "automod", "ai", "access", "cases"];
const TITLES = { overview: "Overview", general: "General", security: "Security", automod: "Automod", ai: "AI", access: "Staff levels", cases: "Cases" };

async function server(id, tab) {
  show(h("p", { class: "muted" }, "Loading…"));
  const g = await api(`/guilds/${id}`);
  document.title = `${g.name} · Ancile`;
  const tabs = SECTION_ORDER.filter((t) => t === "overview" || (t === "cases" ? g.cases : g.edit.includes(t)));
  if (!tabs.includes(tab)) tab = "overview";
  const main = h("div", { class: "page" });
  app.replaceChildren(h("div", { class: "inner" },
    h("a", { class: "crumb", href: "#/" }, "All servers"),
    h("div", { class: "head" }, avatar(g), h("div", {}, h("h1", {}, g.name), h("span", {}, `${g.members.toLocaleString()} members`))),
    h("nav", { class: "tabs", "aria-label": "Sections" },
      tabs.map((t) => h("button", { type: "button", "aria-current": t === tab ? "page" : null, onclick: () => (location.hash = `#/${id}/${t}`) }, TITLES[t]))),
    main,
  ));
  const view = { overview, general, security, automod, ai, access, cases }[tab];
  main.append(...[].concat(await view(g)));
}

function overview(g) {
  const acts = g.week.actions;
  const total = acts.reduce((n, a) => n + a.total, 0);
  const byBot = acts.reduce((n, a) => n + a.byBot, 0);
  const cards = g.week.cards.reduce((n, c) => n + c.n, 0);
  const s = g.settings;
  const budget = Math.round((g.week.aiTokensToday / Math.max(1, s.ai.dailyTokens)) * 100);
  const top = Math.max(1, ...acts.map((a) => a.total));
  const NAMES = { delete: "Messages removed", timeout: "Timeouts", warn: "Warnings", kick: "Kicks", ban: "Bans", unban: "Unbans", untimeout: "Timeouts ended", quarantine: "Quarantines", release: "Releases", purge: "Purges", lock: "Locks", unlock: "Unlocks", slowmode: "Slow mode", incident: "Incidents", operator: "Requests done" };
  const state = (name, on, text) => h("div", { class: "state" }, h("span", {}, name), h("b", { class: on ? null : "off" }, text ?? (on ? "On" : "Off")));
  const title = total ? `${total} ${total === 1 ? "action" : "actions"} this week, ${byBot} by Ancile itself` : "A quiet week";
  return [
    h("h2", {}, title),
    h("p", { class: "lead" }, "The last 7 days on this server."),
    h("div", { class: "figures" },
      h("div", { class: "fig" }, h("b", {}, total), h("span", {}, "actions on members and messages")),
      h("div", { class: "fig hot" }, h("b", {}, byBot), h("span", {}, "taken by Ancile without anyone asking")),
      h("div", { class: "fig" }, h("b", {}, cards), h("span", {}, "cards for staff to decide: AI, reports and appeals")),
      h("div", { class: `fig${budget >= 80 ? " hot" : ""}` }, h("b", {}, `${budget}%`), h("span", {}, "of today's AI budget used")),
    ),
    h("div", { class: "split" },
      h("section", { class: "block" },
        h("h3", {}, "What was done"),
        acts.length
          ? [h("div", { class: "bars" }, acts.map((a) => h("div", { class: "bar" },
              h("span", {}, NAMES[a.kind] ?? a.kind),
              h("span", { class: "track" }, h("span", { class: "all", style: `width:${(a.total / top) * 100}%` }), h("span", { class: "bot", style: `width:${(a.byBot / top) * 100}%` })),
              h("span", {}, a.total)))),
            h("div", { class: "key" }, h("span", {}, h("i", { style: "background:var(--gold)" }), "By Ancile"), h("span", {}, h("i", { style: "background:var(--mute)" }), "By staff"))]
          : h("p", { class: "muted" }, "Nothing this week."),
      ),
      h("section", { class: "block" },
        h("h3", {}, "Protection"),
        state("Anti-nuke", s.antinuke.enabled),
        state("Anti-raid", s.raid.enabled),
        state("Spam and hacked accounts", s.heat.enabled),
        state("Backups", s.backups.enabled),
        state("AI", s.ai.mode !== "off", { off: "Off", suggest: "Suggests, staff decide", auto: "Removes clear cases" }[s.ai.mode]),
        state("Staff levels", true, s.access.enabled ? `On, ${s.access.levels.length} levels` : "Off, Discord permissions decide"),
        g.backups.length ? h("p", { class: "muted" }, `Latest backup ${ago(g.backups[0].createdAt)}. Restore with /backup in Discord.`) : h("p", { class: "muted" }, "No backup yet."),
      ),
    ),
  ];
}

// ---------- Form building ----------

/** Reads and writes one value inside the settings copy by a dotted path. */
const get = (o, path) => path.split(".").reduce((x, k) => x?.[k], o);
function set(o, path, v) {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((x, k) => (x[k] ??= {}), o)[last] = v;
}

function field(label, help, control, wide = false) {
  return h("div", { class: `field${wide ? " wide" : ""}` }, h("label", {}, h("b", {}, label), help ? h("span", {}, help) : null), control);
}

function toggle(draft, path, label, help) {
  const input = h("input", { type: "checkbox", checked: Boolean(get(draft, path)), "aria-label": label, onchange: (e) => set(draft, path, e.target.checked) });
  return field(label, help, h("span", { class: "switch" }, input, h("i")));
}

function choice(draft, path, label, help, options) {
  const sel = h("select", { "aria-label": label, onchange: (e) => set(draft, path, e.target.value === "" ? null : e.target.value) },
    options.map(([value, text]) => h("option", { value: value ?? "", selected: (get(draft, path) ?? "") === (value ?? "") }, text)));
  return field(label, help, sel);
}

function number(draft, path, label, help, min, max) {
  const input = h("input", { type: "number", min, max, value: get(draft, path), "aria-label": label, onchange: (e) => set(draft, path, Math.max(min, Math.min(max, Math.round(Number(e.target.value) || 0)))) });
  return field(label, help, input);
}

function text(draft, path, label, help, max, rows = false, toList = false) {
  const value = get(draft, path);
  const attrs = { "aria-label": label, maxlength: toList ? null : max, value: toList ? value.join("\n") : value,
    oninput: (e) => set(draft, path, toList ? e.target.value.split(/[\n,]/).map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, max) : e.target.value) };
  return field(label, help, rows ? h("textarea", attrs) : h("input", { type: "text", ...attrs }), rows);
}

function picks(draft, path, label, help, items, kind) {
  const chosen = new Set(get(draft, path));
  const box = h("div", { class: "picks", role: "group", "aria-label": label },
    items.map((x) => h("label", {},
      h("input", { type: "checkbox", checked: chosen.has(x.id), onchange: (e) => { e.target.checked ? chosen.add(x.id) : chosen.delete(x.id); set(draft, path, [...chosen]); } }),
      kind === "role" ? h("span", { class: "dot", style: `background:${x.color ? `#${x.color.toString(16).padStart(6, "0")}` : "#6b5d55"}` }) : "#",
      x.name)));
  return field(label, help, box, true);
}

const channelOptions = (g, none) => [[null, none], ...g.channels.map((c) => [c.id, `#${c.name}`])];

/** A section with a Save button that sends only this part. */
function sectionForm(g, name, title, lead, build) {
  const draft = structuredClone(g.settings);
  const msg = h("span", { class: "msg", role: "status" });
  const save = h("button", { class: "btn primary", type: "submit" }, "Save");
  const form = h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      save.disabled = true;
      msg.className = "msg";
      msg.textContent = "Saving…";
      try {
        const { settings } = await api(`/guilds/${g.id}/settings/${name}`, { method: "PUT", body: JSON.stringify(draft) });
        g.settings = settings;
        msg.className = "msg ok";
        msg.textContent = "Saved.";
      } catch (err) {
        msg.className = "msg bad";
        msg.textContent = err.message;
      } finally {
        save.disabled = false;
      }
    },
  }, build(draft), h("div", { class: "savebar" }, msg, save));
  return [h("h2", {}, title), h("p", { class: "lead" }, lead), form];
}

const SENS = [["low", "Low: only clear cases"], ["normal", "Normal"], ["high", "High: acts sooner"]];

function general(g) {
  return sectionForm(g, "general", "General", "Where Ancile posts, and how it talks to members.", (d) => [
    h("div", { class: "card" },
      choice(d, "logChannelId", "Log channel", "Every staff action is posted here. Pick a channel only staff can read.", channelOptions(g, "None")),
      choice(d, "alertChannelId", "Alert channel", "Attacks, reports and AI cards. Empty: the log channel.", channelOptions(g, "Same as the log channel")),
      toggle(d, "dmMembers", "Tell members by DM", "When they're warned, timed out, kicked or banned, with the reason and an Appeal button."),
    ),
    h("div", { class: "card" },
      h("h3", {}, "Welcome message"),
      choice(d, "welcome.channelId", "Channel", "Where new members are greeted. None: no greeting.", channelOptions(g, "None")),
      text(d, "welcome.text", "Text", "{user} is the new member, {server} the server, {count} the number of members.", 1500, true),
    ),
  ]);
}

function security(g) {
  const verify = g.settings.verifyRoleId;
  return sectionForm(g, "security", "Security", "Protection against nukes, raids, spam and hacked accounts.", (d) => [
    h("div", { class: "card" },
      h("h3", {}, "Anti-nuke"),
      h("p", { class: "muted" }, "Someone deleting, banning or handing out dangerous permissions in bulk is stopped, and the damage is repaired."),
      toggle(d, "antinuke.enabled", "On", null),
      choice(d, "antinuke.sensitivity", "Sensitivity", null, SENS),
      toggle(d, "antinuke.repair", "Repair from the backup", "Put back deleted channels and roles after an attack."),
    ),
    h("div", { class: "card" },
      h("h3", {}, "Anti-raid"),
      toggle(d, "raid.enabled", "On", "Waves of suspicious new accounts are removed and invites pause."),
      choice(d, "raid.sensitivity", "Sensitivity", null, SENS),
      choice(d, "raid.action", "What happens to raiders", null, [["kick", "Kick"], ["timeout", "Time out"], ["ban", "Ban"]]),
      number(d, "gate.minAgeHours", "Minimum account age (hours)", "New accounts younger than this are kicked. 0: no minimum.", 0, 8760),
      toggle(d, "gate.needAvatar", "Need a profile picture", "Accounts without one are kicked on joining."),
    ),
    h("div", { class: "card" },
      h("h3", {}, "Spam and hacked accounts"),
      toggle(d, "heat.enabled", "On", "Floods, the same message in many channels, and accounts that suddenly post scams."),
      choice(d, "heat.sensitivity", "Sensitivity", null, SENS),
    ),
    h("div", { class: "card" },
      h("h3", {}, "Backups and verification"),
      toggle(d, "backups.enabled", "Backups twice a day", "Also made before big actions. Restore with /backup in Discord."),
      verify
        ? field("Verification", "New members solve a picture code to get a role. Change the role with /verification post in Discord.",
            h("label", { class: "rank" }, h("input", { type: "checkbox", onchange: (e) => set(d, "verifyRoleId", e.target.checked ? null : verify) }), " Turn verification off"))
        : field("Verification", "Off. Turn it on with /verification post in Discord.", h("span", { class: "muted" }, "Off")),
    ),
    g.you.owner ? null : h("p", { class: "muted" }, "Only the server owner can change who is trusted by anti-nuke (/security trust)."),
  ]);
}

function automod(g) {
  return sectionForm(g, "automod", "Automod", "What is removed automatically. Staff are never checked.", (d) => [
    h("div", { class: "card" },
      toggle(d, "automod.slurs", "Slurs", "Also in disguised spellings."),
      toggle(d, "automod.scams", "Scam sites", "From a list of known sites, and look-alike domains."),
      toggle(d, "automod.followLinks", "Follow links", "Open links to see where they really end, including short links and redirects."),
      toggle(d, "automod.files", "Dangerous files", "Programs and scripts, also inside archives and disguised as other files."),
      toggle(d, "automod.invites", "Invites to other servers", null),
      toggle(d, "automod.nsfw", "Sexual pictures", "Outside channels marked as age-restricted."),
    ),
    h("div", { class: "card" },
      text(d, "automod.allowDomains", "Allowed sites", "One per line, for example youtube.com. Links there are never removed.", 200, true, true),
    ),
    h("div", { class: "card" },
      picks(d, "automod.ignoreChannelIds", "Channels that aren't checked", null, g.channels, "channel"),
      picks(d, "automod.ignoreRoleIds", "Roles that aren't checked", null, g.roles, "role"),
    ),
  ]);
}

function ai(g) {
  return sectionForm(g, "ai", "AI", "What the AI may read and do. It never kicks or bans, and threats, self-harm and anything about minors always go to people.", (d) => [
    h("div", { class: "card" },
      choice(d, "ai.mode", "Mode", "Start with Suggest and see if you agree with it.", [["off", "Off"], ["suggest", "Suggest: staff get a card and decide"], ["auto", "Automatic: clear cases are removed, the rest goes to staff"]]),
      choice(d, "ai.scan", "What it reads", null, [["reports", "Only reported messages"], ["suspicious", "Reports and messages the fixed checks find odd"], ["all", "Every message (uses much more of the budget)"]]),
      text(d, "ai.rules", "Your rules", "In plain words. The AI judges by these.", 4000, true),
      number(d, "ai.maxTimeoutHours", "Longest timeout it may give (hours)", null, 1, 672),
      number(d, "ai.dailyTokens", "Daily budget (tokens)", "When it's used up, the AI waits until tomorrow. Commands keep working.", 0, 100000000),
      toggle(d, "ai.operator", "Staff can tag the bot and ask", "For example: \"@Ancile time out everyone who posted that link\". Who may ask is set under Staff levels."),
      picks(d, "ai.giveRoleIds", "Roles it may give when staff ask", "For example a Muted role. It gives no other roles, and never one with staff permissions.", g.roles, "role"),
    ),
  ]);
}

// ---------- Staff levels ----------

function access(g) {
  return sectionForm(g, "access", "Staff levels", "Which staff may use which parts of Ancile. Levels only take rights away: nobody can do more than their Discord permissions allow. The owner and administrators can always do everything.", (d) => {
    const a = d.access;
    const levelsBox = h("div");
    const grantsBox = h("div");
    const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "level";

    function drawLevels() {
      levelsBox.replaceChildren(
        ...a.levels.map((l, n) => {
          const chosen = new Set(l.roleIds);
          return h("div", { class: "level" },
            h("div", { class: "line" },
              h("span", { class: "n" }, n + 1),
              h("input", { type: "text", value: l.name, maxlength: 40, "aria-label": "Level name", oninput: (e) => { l.name = e.target.value; drawGrants(); } }),
              h("label", { class: "rank" }, "Requests a day ", h("input", { type: "number", min: 0, max: 1000, value: l.aiPerDay, "aria-label": "Requests to the bot per person per day, 0 for no own limit", onchange: (e) => (l.aiPerDay = Math.max(0, Math.min(1000, Math.round(Number(e.target.value) || 0)))) })),
              h("button", { class: "btn small", type: "button", disabled: n === 0, "aria-label": "Move down", onclick: () => { [a.levels[n - 1], a.levels[n]] = [a.levels[n], a.levels[n - 1]]; redraw(); } }, "↓"),
              h("button", { class: "btn small", type: "button", disabled: n === a.levels.length - 1, "aria-label": "Move up", onclick: () => { [a.levels[n + 1], a.levels[n]] = [a.levels[n], a.levels[n + 1]]; redraw(); } }, "↑"),
              h("button", { class: "btn small", type: "button", onclick: () => { a.levels.splice(n, 1); for (const k of Object.keys(a.grants)) if (a.grants[k] === l.id) delete a.grants[k]; redraw(); } }, "Delete"),
            ),
            h("div", { class: "picks", role: "group", "aria-label": `Roles in ${l.name}` },
              g.roles.map((r) => h("label", {},
                h("input", { type: "checkbox", checked: chosen.has(r.id), onchange: (e) => {
                  // A role belongs to one level only.
                  for (const other of a.levels) other.roleIds = other.roleIds.filter((x) => x !== r.id);
                  if (e.target.checked) l.roleIds.push(r.id);
                  drawLevels();
                } }),
                h("span", { class: "dot", style: `background:${r.color ? `#${r.color.toString(16).padStart(6, "0")}` : "#6b5d55"}` }), r.name))),
          );
        }),
        a.levels.length < 10 ? h("button", { class: "btn add", type: "button", onclick: () => {
          let id = slug(`level ${a.levels.length + 1}`);
          while (a.levels.some((l) => l.id === id)) id = `${id}-x`;
          a.levels.push({ id, name: `Level ${a.levels.length + 1}`, roleIds: [], aiPerDay: 0 });
          redraw();
        } }, "Add a level") : null,
      );
    }

    function drawGrants() {
      if (!a.levels.length) return grantsBox.replaceChildren(h("p", { class: "muted" }, "Add a level first."));
      grantsBox.replaceChildren(h("table", { class: "stack" },
        h("thead", {}, h("tr", {}, h("th", {}, "Ability"), h("th", {}, "Lowest level that may"))),
        g.abilities.map((ab) => h("tr", {},
          h("td", { "data-l": "Ability" }, ab.label),
          h("td", { "data-l": "Level" }, h("select", { "aria-label": ab.label, onchange: (e) => (e.target.value ? (a.grants[ab.id] = e.target.value) : delete a.grants[ab.id]) },
            h("option", { value: "", selected: !a.grants[ab.id] }, ab.everyLevel ? "Default: every level" : "Default: the top level"),
            a.levels.map((l) => h("option", { value: l.id, selected: a.grants[ab.id] === l.id }, l.name || "(no name)")))),
        ))));
    }

    const redraw = () => { drawLevels(); drawGrants(); };
    redraw();
    return [
      h("div", { class: "card" }, toggle(d, "access.enabled", "Staff levels on", "Off: Discord's permissions alone decide. On: staff also need a level, and each ability needs the level chosen below.")),
      h("div", { class: "card" }, h("h3", {}, "Levels"), h("p", { class: "muted" }, "Lowest first. A member's level is the highest one any of their roles is in. Each level can do everything the levels below it can."), levelsBox),
      h("div", { class: "card" }, h("h3", {}, "Who may do what"), grantsBox),
    ];
  });
}

// ---------- Cases ----------

async function cases(g) {
  const body = h("tbody");
  const more = h("button", { class: "btn", type: "button" }, "Show older");
  let last = null;
  const user = (id) => (id ? h("code", {}, id) : h("span", { class: "muted" }, "erased"));
  async function load() {
    more.disabled = true;
    const list = await api(`/guilds/${g.id}/cases${last ? `?before=${last}` : ""}`);
    for (const c of list) {
      body.append(h("tr", {},
        h("td", { class: "num", "data-l": "Case" }, c.number),
        h("td", { "data-l": "What" }, c.what, c.status === "failed" ? h("span", { class: "tag fail" }, " (failed)") : null),
        h("td", { "data-l": "Who" }, user(c.targetId)),
        h("td", { "data-l": "By" }, c.byBot ? h("span", { class: "tag bot" }, "Ancile") : user(c.staffId)),
        h("td", { "data-l": "Reason" }, c.reason, c.detail ? h("div", { class: "muted" }, c.detail) : null),
        h("td", { "data-l": "When", title: when(c.createdAt) }, ago(c.createdAt)),
      ));
      last = c.number;
    }
    more.disabled = false;
    if (list.length < 25) more.remove();
  }
  more.onclick = () => load().catch((e) => more.replaceWith(h("p", { class: "msg bad" }, e.message)));
  await load();
  return [
    h("h2", {}, "Cases"),
    h("p", { class: "lead" }, "Everything staff and Ancile did, newest first. Look up one person with /case in Discord."),
    h("div", { class: "card" }, body.children.length ? h("table", { class: "stack" }, h("thead", {}, h("tr", {}, ["Case", "What", "Who", "By", "Reason", "When"].map((x) => h("th", {}, x)))), body) : h("p", { class: "muted" }, "Nothing yet.")),
    more,
  ];
}

// ---------- Routing ----------

let me = null;

async function route() {
  try {
    if (!me) {
      me = await api("/me");
      header(me);
    }
    const [, id, tab] = location.hash.split("/");
    if (id && /^\d{5,20}$/.test(id)) await server(id, tab || "overview");
    else await servers();
  } catch (e) {
    if (e.signin) return signedOut(new URLSearchParams(location.search).get("signin"));
    show(h("h2", {}, "That didn't work"), h("p", { class: "note" }, e.message), h("a", { href: "#/" }, "Back to your servers"));
  }
}

addEventListener("hashchange", route);
route();
