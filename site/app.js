"use strict";
/* ---------- helpers ---------- */
const $ = (s) => document.querySelector(s);
function h(tag, props, ...kids) {
  const el = document.createElementNS(h.svg.has(tag) ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xhtml", tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked" || k === "open" || k === "disabled" || k === "draggable") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
h.svg = new Set(["svg", "g", "rect", "path", "line", "text"]);
const plural = (n, one, many) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many || one + "s"}`;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const day = (s) => new Date(s + "T12:00:00");
const plusDays = (s, n) => { const d = day(s); d.setDate(d.getDate() + n); return iso(d); };
const fmtDay = (s) => day(s).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const fmtMonth = (m, long) => day(m + "-01").toLocaleDateString("en-GB", { month: long ? "long" : "short", year: "numeric" });
const monthsBack = (m, n) => { const d = day(m + "-01"); d.setMonth(d.getMonth() - n); return iso(d).slice(0, 7); };
const params = new URLSearchParams(location.search);
const today = () => params.get("today") || iso(new Date());
const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

/* ---------- saved progress: a small JSON file per project in the GitHub repository ---------- */
let site, projects = {}, me = null;
const local = ["localhost", "127.0.0.1"].includes(location.hostname);
const TOKEN = "scc-token";
const token = () => LS.get(TOKEN, "");
const live = () => Boolean(site.repo) && !local;
const canEdit = () => !live() || Boolean(token());
const save = { state: "idle", error: "" };

function applyOps(doc, ops) {
  const out = structuredClone(doc || {});
  for (const { p, v } of ops) {
    let o = out;
    for (const k of p.slice(0, -1)) o = Object.hasOwn(o, k) && o[k] && typeof o[k] === "object" ? o[k] : (o[k] = {});
    const last = p[p.length - 1];
    if (v === null) delete o[last]; else o[last] = v;
  }
  return out;
}
const pendKey = (id) => `scc-pending-${id}`;
const localKey = (id) => `scc-local-${id}`;
class Store {
  constructor(id, baked) {
    this.id = id;
    this.pending = LS.get(pendKey(id), []);
    this.base = !live() ? LS.get(localKey(id), null) || baked || {} : baked || {};
    this.timer = 0; this.busy = false;
  }
  get doc() { return this._doc ||= applyOps(this.base, this.pending); }
  set(changes) {
    const ops = changes.map(([p, v]) => ({ p, v: v === undefined ? null : v }));
    if (!live()) {
      this.base = applyOps(this.base, ops); this._doc = null;
      const ok = LS.set(localKey(this.id), this.base);
      save.state = ok ? "idle" : "error"; save.error = ok ? "" : "This browser blocks saving.";
    } else {
      this.pending.push(...ops); this._doc = null; LS.set(pendKey(this.id), this.pending);
      save.state = "busy"; clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 1500);
    }
    render();
  }
  async flush() {
    if (this.busy || !this.pending.length || !token()) return;
    this.busy = true;
    const sending = this.pending.slice();
    try {
      for (let attempt = 0; ; attempt++) {
        const cur = await gh.read(this.id);
        const next = applyOps(cur.doc, sending);
        next.updated_at = new Date().toISOString();
        const res = await gh.write(this.id, next, cur.sha, message(this.id, sending));
        if (res.ok) { this.base = next; break; }
        if (![409, 422].includes(res.status) || attempt >= 4) throw new Error(await gh.why(res));
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
      this.pending = this.pending.slice(sending.length); LS.set(pendKey(this.id), this.pending);
      this._doc = null; save.state = this.pending.length ? "busy" : "saved"; save.error = "";
    } catch (e) {
      save.state = "error"; save.error = e.message === "Failed to fetch" ? "No connection. Your changes are kept and will be sent when you retry." : e.message;
    }
    this.busy = false;
    if (save.state === "busy") this.flush();
    render(true);
  }
  async refresh() {
    if (!live() || this.busy) return;
    const got = await gh.latest(this.id);
    if (this.busy || !got || (got.updated_at || "") <= (this.base.updated_at || "")) return;
    this.base = got; this._doc = null; render(true);
  }
}
const gh = {
  url: (id) => `https://api.github.com/repos/${site.repo}/contents/state/${id}.json`,
  head: (extra) => ({ Accept: "application/vnd.github+json", ...(token() ? { Authorization: `Bearer ${token()}` } : {}), ...extra }),
  async read(id) {
    const r = await fetch(`${this.url(id)}?ref=${encodeURIComponent(site.branch)}`, { headers: this.head(), cache: "no-store" });
    if (r.status === 404) return { doc: {}, sha: undefined };
    if (!r.ok) throw new Error(await this.why(r));
    const j = await r.json();
    const bytes = Uint8Array.from(atob(j.content.replace(/\s/g, "")), (c) => c.charCodeAt(0));
    return { doc: JSON.parse(new TextDecoder().decode(bytes) || "{}"), sha: j.sha };
  },
  write(id, doc, sha, msg) {
    const bytes = new TextEncoder().encode(JSON.stringify(doc, null, 1) + "\n");
    let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
    return fetch(this.url(id), { method: "PUT", headers: this.head(), body: JSON.stringify({ message: msg, content: btoa(bin), sha, branch: site.branch }) });
  },
  async latest(id) {
    try { return (await this.read(id)).doc; } catch { /* rate limit or offline: try the raw copy */ }
    try {
      const r = await fetch(`https://raw.githubusercontent.com/${site.repo}/${site.branch}/state/${id}.json`, { cache: "no-store" });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  },
  async why(r) {
    if (r.status === 401) return "GitHub no longer accepts your editing key. Sign in again with a new one.";
    if (r.status === 403 || r.status === 404) return "Your editing key cannot save to this repository. It needs Contents: Read and write.";
    return `GitHub answered ${r.status}. Try again in a minute.`;
  },
};
function message(id, ops) {
  const p = projects[id], names = new Set();
  for (const { p: path, v } of ops) if (path[0] === "items" && path[2] === "status") names.add(`${v}: ${find(p, path[1])?.title || path[1]}`);
  const list = [...names];
  return `${p.name}: ${list.length ? list.slice(0, 2).join("; ") + (list.length > 2 ? ` and ${list.length - 2} more` : "") : "update notes and steps"}`;
}

/* ---------- plan model ---------- */
const STATUSES = ["To do", "In progress", "Blocked", "Done"];
const norm = (s) => (STATUSES.includes(s) ? s : "To do");
const extras = (p) => [...p.blogs, ...p.updates];
const raws = (p) => [...p.tasks, ...extras(p).filter((b) => !b.task),
  ...Object.entries(p.store.doc.custom || {}).map(([id, c]) => ({ id, kind: "custom", mode: "Added", time: "", done_when: "", steps: [], status: "To do", ...c, from: c.week, to: c.week }))];
const find = (p, id) => raws(p).find((t) => t.id === id);
function view(p, t) {
  const s = (p.store.doc.items || {})[t.id] || {};
  const shift = s.week === undefined ? 0 : s.week - t.from;
  const steps = t.steps.map((text, i) => ({ text, on: Boolean((s.steps || {})[i]) }));
  const v = { ...t, from: t.from + shift, to: t.to + shift, moved: shift > 0 ? t.from : null, status: norm(s.status || t.status), owner: s.owner ?? t.owner,
    notes: s.notes || "", url: s.url || "", done_at: s.done_at || "", done_by: s.done_by || "", steps, ticked: steps.filter((x) => x.on).length };
  v.done = v.status === "Done";
  v.due = plusDays(p.start_date, v.to * 7 - 3);
  v.late = !v.done && today() >= plusDays(p.start_date, v.to * 7);
  v.extra = extras(p).find((b) => b.task === t.id);
  return v;
}
const all = (p) => raws(p).map((t) => view(p, t));
const lastWeek = (p) => p.weeks[p.weeks.length - 1].n;
const nowWeek = (p) => Math.floor((day(today()) - day(p.start_date)) / 6048e5 + 1e-6) + 1;
const clampWeek = (p, w) => Math.min(Math.max(w, 1), lastWeek(p));
const spanText = (p, a, b) => `${fmtDay(plusDays(p.start_date, (a - 1) * 7))} – ${fmtDay(plusDays(p.start_date, b * 7 - 3))}`;
const weekName = (t) => (t.from < 1 ? "Before week 1" : t.from === t.to ? `Week ${t.from}` : `Weeks ${t.from}–${t.to}`);

function edit(p, id, fields) {
  if (!canEdit()) return signIn();
  p.store.set(Object.entries(fields).map(([k, v]) => [["items", id, ...k.split("/")], v]));
}
function setStatus(p, t, status) {
  edit(p, t.id, status === "Done" ? { status, done_at: today(), done_by: me || null } : { status, done_at: null, done_by: null });
}
function tickStep(p, t, i, on) {
  const f = { [`steps/${i}`]: on || null };
  if (on && t.status === "To do") f.status = "In progress";
  edit(p, t.id, f);
}

/* ---------- small parts ---------- */
const ui = { open: new Set(), view: "list", q: "", status: "", week: "", more: new Set(), refs: new Set() };
const statusPill = (t) => t.late ? h("span", { class: "st late" }, t.status === "Blocked" ? "! Overdue, blocked" : "! Overdue")
  : h("span", { class: "st " + ({ Done: "done", "In progress": "prog", Blocked: "stop" }[t.status] || "") }, ({ Done: "✓ ", "In progress": "◐ ", Blocked: "! " }[t.status] || "") + t.status);

function rich(p, text) {
  const has = (id) => p.library.some((l) => l.id === id);
  const T = "Revisie hub|Revisie subpage|Industry page|Brand page|Blog post";
  const rx = new RegExp(`(https?://[^\\s"),;]+[^\\s"),;.:])|\\b(Brief) ([A-E])\\b|\\b(Email|Procedure) (\\d+)\\b|(Revisie owner map)|(Page templates)|(KPIs tab(?: of the 90-day map)?)|\\b(?:template (${T})|(${T}) template)\\b`, "g");
  const out = []; let at = 0;
  for (const m of text.matchAll(rx)) {
    let to = null;
    if (m[1]) to = m[1];
    else if (m[8]) to = `#/${p.id}/targets`;
    else {
      const id = m[2] ? `brief-${m[3].toLowerCase()}` : m[4] ? `${m[4].toLowerCase()}-${m[5]}` : m[6] ? "owner-map" : m[7] ? "title-formulas" : "template-" + (m[9] || m[10]).toLowerCase().replace(/ /g, "-");
      if (has(id)) to = `#/${p.id}/playbook/${id}`;
    }
    if (!to) continue;
    out.push(text.slice(at, m.index), h("a", { href: to, ...(m[1] ? { target: "_blank", rel: "noopener noreferrer" } : {}) }, m[0]));
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

function taskRow(p, t, opts = {}) {
  const key = (opts.scope || "") + t.id, open = ui.open.has(key), panel = `more-${key}`;
  return h("div", { class: "task" + (t.done ? " isdone" : "") },
    h("div", { class: "top" },
      h("input", { type: "checkbox", class: "tick", checked: t.done, "data-k": "t" + key, "aria-label": `Done: ${t.title}`,
        onchange: (e) => { const on = e.target.checked; e.target.checked = t.done; setStatus(p, t, on ? "Done" : t.ticked ? "In progress" : "To do"); } }),
      h("div", {},
        h("button", { class: "name", "data-k": "n" + key, "aria-expanded": String(open), "aria-controls": panel, onclick: () => { open ? ui.open.delete(key) : ui.open.add(key); render(); } }, t.title),
        t.kind === "blog" ? h("div", { class: "small muted" }, t.english) : t.kind === "page" ? h("div", { class: "small muted" }, t.page)
          : t.extra ? h("div", { class: "small muted" }, t.extra.kind === "blog" ? `Blog topic: ${t.extra.title}` : `Page: ${t.extra.page}`) : null,
        t.detail ? h("div", { class: "small muted" }, rich(p, t.detail)) : null,
        h("div", { class: "meta" },
          t.mode && t.mode !== "Setup" ? h("span", {}, h("b", {}, t.mode)) : null,
          opts.week || t.from !== t.to || t.late ? h("span", {}, t.from < 1 ? "Before week 1" : `${weekName(t)} (${t.late ? "was " : ""}due ${fmtDay(t.date && !t.moved ? t.date : t.due)})`)
            : t.date && !t.moved ? h("span", {}, `${t.kind === "blog" ? "Publish" : "Update"} ${fmtDay(t.date)}`) : null,
          t.owner ? h("span", {}, t.owner) : h("span", {}, "No owner yet"),
          t.time ? h("span", {}, t.time) : null,
          t.steps.length ? h("span", {}, `${t.ticked}/${t.steps.length} steps`) : null,
          t.moved ? h("span", {}, `Moved from week ${t.moved}`) : null,
          t.done && t.done_at ? h("span", {}, `Done ${fmtDay(t.done_at)}${t.done_by ? ` by ${t.done_by}` : ""}`) : null)),
      statusPill(t)),
    open ? taskMore(p, t, key, panel) : null);
}

function taskMore(p, t, key, panel) {
  const field = (label, name, attrs = {}) => h("label", {}, label, h("input", { type: "text", value: t[name], "data-k": name + key, ...attrs, onchange: (e) => edit(p, t.id, { [name]: e.target.value.trim() || (t.kind !== "blog" && name === "owner" ? "" : null) }) }));
  return h("div", { class: "more", id: panel },
    t.kind === "blog" ? blogFacts(p, t) : t.kind === "page" ? pageFacts(p, t) : null,
    t.steps.length ? h("ul", { class: "steps" }, t.steps.map((s, i) => h("li", {}, h("label", { class: s.on ? "on" : "" },
      h("input", { type: "checkbox", class: "tick s", checked: s.on, "data-k": `s${i}${key}`, onchange: (e) => { const on = e.target.checked; e.target.checked = s.on; tickStep(p, t, i, on); } }),
      h("span", {}, rich(p, s.text)))))) : null,
    t.done_when || t.lever ? h("dl", {}, t.done_when ? [h("dt", {}, "Done when"), h("dd", {}, t.done_when)] : null, t.lever ? [h("dt", {}, "Supports"), h("dd", {}, t.lever)] : null) : null,
    h("div", { class: "fields" },
      h("label", {}, "Status", h("select", { value: t.status, "data-k": "st" + key, onchange: (e) => setStatus(p, t, e.target.value) }, STATUSES.map((s) => h("option", { value: s, ...(s === t.status ? { selected: true } : {}) }, s)))),
      field("Owner", "owner", { placeholder: "Name" }),
      t.kind === "blog" || t.extra?.kind === "blog" ? field("Published link", "url", { placeholder: "https://…", inputmode: "url" }) : null),
    h("label", { class: "wide" }, "Notes", h("textarea", { "data-k": "no" + key, onchange: (e) => edit(p, t.id, { notes: e.target.value.trim() || null }) }, t.notes)),
    h("div", { class: "row" },
      !t.done && t.kind !== "setup" ? h("button", { class: "btn", onclick: () => edit(p, t.id, { week: Math.max(t.from + 1, t.late ? nowWeek(p) - (t.to - t.from) : 0) }) }, t.late ? "Move to this week" : "Move to next week") : null,
      t.moved ? h("button", { class: "btn", onclick: () => edit(p, t.id, { week: null }) }, "Put back in original week") : null,
      t.kind === "custom" ? h("button", { class: "btn", onclick: () => { if (canEdit() && confirm(`Delete "${t.title}"?`)) p.store.set([[["custom", t.id], null], [["items", t.id], null]]); } }, "Delete task") : null));
}
const siteUrl = (p, path) => `https://${p.site}${path}`;
function blogFacts(p, b) {
  return h("dl", {},
    h("dt", {}, "Main search"), h("dd", {}, b.search),
    b.also.length ? [h("dt", {}, "Also covers"), h("dd", {}, b.also.join(", "))] : null,
    h("dt", {}, "Why this topic"), h("dd", {}, b.why),
    h("dt", {}, "Search data"), h("dd", {}, b.evidence),
    h("dt", {}, "What to cover"), h("dd", {}, h("ul", {}, b.cover.map((c) => h("li", {}, c)))),
    h("dt", {}, b.type === "Update existing" ? "Page to update" : "Link to"), h("dd", {}, h("a", { href: siteUrl(p, b.link), target: "_blank", rel: "noopener noreferrer" }, b.link)));
}
function copyBtn(text, label = "Copy") {
  return h("button", { class: "link small", onclick: async (e) => { const b = e.target; try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Select the text to copy it"; } setTimeout(() => (b.textContent = label), 2000); } }, label);
}
function pageFacts(p, u) {
  const months = Object.entries(u.history).slice(-6), done = view(p, find(p, u.task || u.id)).done_at.slice(0, 7), plan = u.part_of && find(p, u.part_of);
  return h("dl", {},
    h("dt", {}, "Page"), h("dd", {}, h("a", { href: siteUrl(p, u.page), target: "_blank", rel: "noopener noreferrer" }, u.page)),
    h("dt", {}, "Why now"), h("dd", {}, u.why),
    plan ? [h("dt", {}, "In the plan"), h("dd", {}, "Part of ", h("a", { href: `#/${p.id}/week/${clampWeek(p, view(p, plan).from)}`, onclick: () => ui.open.add(plan.id) }, `“${plan.title}”`), ". That task has its own tick.")] : null,
    h("dt", {}, "Main search"), h("dd", {}, u.search),
    u.also ? [h("dt", {}, "Also aims at"), h("dd", {}, u.also)] : null,
    h("dt", {}, "Numbers before"), h("dd", {}, u.evidence),
    u.title_now ? [h("dt", {}, "Title now"), h("dd", {}, u.title_now)] : null,
    h("dt", {}, "New title"), h("dd", {}, h("b", {}, u.new_title), " ", copyBtn(u.new_title)),
    h("dt", {}, "New description"), h("dd", {}, u.new_description, " ", copyBtn(u.new_description)),
    u.changes.length ? [h("dt", {}, "What to change"), h("dd", {}, h("ul", {}, u.changes.map((c) => h("li", {}, rich(p, c)))))] : null,
    months.length ? [h("dt", {}, "Results per month"), h("dd", {}, table(["Month", "Clicks", "Views", "Position"], months.map(([m, x]) => [fmtMonth(m) + (m === done ? " (updated)" : ""), x.clicks, x.impressions.toLocaleString("en-GB"), x.position?.toFixed(1) ?? "–"])))] : null);
}
const listOf = (p, items, opts) => h("div", { class: "list" }, items.map((t) => taskRow(p, t, opts)));

function run(p, current, target) {
  const items = all(p), n = lastWeek(p), phases = p.phases;
  return h("div", { class: "noprint" },
    h("div", { class: "phases", style: `grid-template-columns:repeat(${n},minmax(0,1fr))` }, phases.map((f) => h("span", { style: `grid-column:${f.from}/${f.to + 1}` }, f.name))),
    h("div", { class: "run" }, p.weeks.map((w) => {
      const mine = items.filter((t) => t.from <= w.n && t.to >= w.n), done = mine.filter((t) => t.done).length, late = mine.some((t) => t.late);
      return h("a", { href: target(w.n), "aria-current": w.n === current ? "true" : null, class: late ? "late" : "", title: `Week ${w.n}: ${w.title}`, "aria-label": `Week ${w.n}, ${done} of ${mine.length} done${late ? ", has overdue tasks" : ""}` },
        h("i", { style: `--p:${mine.length ? (done / mine.length) * 100 : 0}%` }), String(w.n));
    })));
}
const head = (title, sub, ...right) => h("div", { class: "head" }, h("div", {}, h("h1", {}, title), sub ? h("p", {}, sub) : null), h("div", { class: "row noprint" }, right));
const progress = (items) => { const d = items.filter((t) => t.done).length; return { d, n: items.length, pct: items.length ? Math.round((d / items.length) * 100) : 0 }; };

/* ---------- pages ---------- */
function pageOverview() {
  return [head("Both projects", "Each project keeps its own plan, blog calendar, targets and reports. Nothing is added together here."),
    h("div", { class: "two" }, Object.values(projects).map((p) => {
      const items = all(p), pr = progress(items), w = nowWeek(p), cw = clampWeek(p, w), blogs = extraViews(p, p.blogs), late = items.filter((t) => t.late).length;
      const next = items.filter((t) => !t.done && t.from <= cw && (t.kind !== "setup" || w < 1 || t.late)).sort(order)[0];
      const ms = fullMonths(p), m = ms[ms.length - 1], tot = m && p.report.totals[m], prev = m && p.report.totals[monthsBack(m, 1)];
      return h("div", { class: "panel space", "data-project": p.id },
        h("div", {}, h("h2", {}, h("a", { href: `#/${p.id}/week` }, p.name)), h("p", { class: "muted small" }, w < 1 ? `Starts ${fmtDay(p.start_date)}` : w > lastWeek(p) ? "Plan period finished" : `Week ${w} of ${lastWeek(p)}`, ` · ${p.site}`)),
        h("div", {}, h("div", { class: "sec small" }, h("span", {}, `${pr.d} of ${plural(pr.n, "item")} done`), h("span", {}, `${pr.pct}%`)), h("div", { class: "meter", role: "img", "aria-label": `${pr.pct}% done` }, h("i", { style: `width:${pr.pct}%` }))),
        h("div", { class: "facts" },
          h("div", {}, h("b", { class: late ? "down" : "" }, String(late)), h("span", {}, "overdue")),
          h("div", {}, h("b", {}, `${blogs.filter((b) => b.done).length}/${blogs.length}`), h("span", {}, "blogs published")),
          tot ? h("div", {}, h("b", {}, tot.clicks.toLocaleString("en-GB")), h("span", {}, `Google clicks, ${fmtMonth(m)}`), prev ? delta(tot.clicks, prev.clicks, "up", "vs " + fmtMonth(monthsBack(m, 1))) : null) : null),
        next ? h("div", {}, h("div", { class: "small muted" }, "Next up"), h("b", {}, next.title), h("div", { class: "small muted" }, weekName(next))) : null,
        h("div", { class: "row" }, h("a", { class: "btn", href: `#/${p.id}/week` }, "Open tasks"), h("a", { class: "btn", href: `#/${p.id}/report` }, "Open report")));
    }))];
}
const rank = { Setup: 0, Primary: 1, "": 1, Xylem: 2, Secondary: 3, Added: 4, "Page update": 5, Blog: 6 };
const order = (a, b) => (rank[a.mode] ?? 4) - (rank[b.mode] ?? 4) || a.from - b.from;

function pageWeek(p, arg) {
  const now = nowWeek(p), w = clampWeek(p, Number(arg) || now), wk = p.weeks[w - 1], items = all(p), isNow = w === clampWeek(p, now);
  const mine = items.filter((t) => t.from <= w && t.to >= w && t.from > 0).sort(order), late = isNow ? items.filter((t) => t.late && !(t.from <= w && t.to >= w)).sort((a, b) => a.from - b.from) : [];
  const setup = items.filter((t) => t.kind === "setup"), showSetup = setup.length && w === 1 && (now < 1 || setup.some((t) => !t.done));
  const lateRest = showSetup ? late.filter((t) => t.kind !== "setup") : late;
  const plan = mine.filter((t) => !["blog", "page"].includes(t.kind)), blog = mine.filter((t) => t.kind === "blog"), upd = mine.filter((t) => t.kind === "page");
  return [run(p, w, (n) => `#/${p.id}/week/${n}`),
    now < 1 && w === 1 ? h("p", { class: "note plain" }, `The plan starts on ${day(p.start_date).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}. `, setup.length ? "Use the days before it for the access and setup list below." : "This is a preview of week 1.") : null,
    p.start_date_assumed && w === 1 ? h("p", { class: "note" }, `The Money Map gives week numbers but no dates. Week 1 is set to ${fmtDay(p.start_date)}, the same as IPG. You can change it in config.json.`) : null,
    head(`Week ${w}: ${wk.title}`, [`${spanText(p, w, w)}. `, wk.why], h("button", { class: "btn", onclick: () => addTask(p, w) }, "Add task")),
    lateRest.length ? h("section", {}, h("h2", {}, "Overdue from earlier weeks"), listOf(p, lateRest, { week: true })) : null,
    showSetup ? h("section", {}, h("div", { class: "sec" }, h("h2", {}, "Before week 1: access and setup"), h("span", { class: "small muted" }, `${setup.filter((t) => t.done).length} of ${setup.length} done`)), listOf(p, setup)) : null,
    h("section", {}, h("div", { class: "sec" }, h("h2", {}, "Tasks"), h("span", { class: "small muted" }, `${plan.filter((t) => t.done).length} of ${plan.length} done`)), plan.length ? listOf(p, plan) : h("p", { class: "muted" }, "No tasks planned this week.")),
    upd.length ? h("section", {}, h("h2", {}, "Page to update this week"), listOf(p, upd)) : null,
    blog.length ? h("section", {}, h("h2", {}, "Blog this week"), listOf(p, blog)) : null];
}

function pagePlan(p) {
  const items = all(p), f = items.filter((t) => (!ui.status || (ui.status === "Overdue" ? t.late : t.status === ui.status)) && (!ui.week || (t.from <= +ui.week && t.to >= +ui.week))
    && (!ui.q || [t.title, t.page, t.owner, t.notes, t.mode, ...t.steps.map((s) => s.text)].join(" ").toLowerCase().includes(ui.q.toLowerCase())));
  const pr = progress(items), pick = (key, label, opts) => h("select", { "aria-label": label, "data-k": "f" + key, onchange: (e) => { ui[key] = e.target.value; render(); } }, opts.map(([v, t]) => h("option", { value: v, ...(String(ui[key]) === String(v) ? { selected: true } : {}) }, t)));
  const weeks = [...new Set(f.map((t) => t.from))].sort((a, b) => a - b);
  return [head("Full plan", `${pr.d} of ${plural(pr.n, "item")} done (${pr.pct}%). Includes the weekly blogs and page updates.`,
      ["list", "board"].map((v) => h("button", { class: "btn", "aria-pressed": String(ui.view === v), "data-k": "v" + v, onclick: () => { ui.view = v; render(); } }, v === "list" ? "List" : "Board")),
      h("button", { class: "btn", onclick: () => addTask(p, clampWeek(p, nowWeek(p))) }, "Add task")),
    h("div", { class: "row", style: "margin-bottom:18px" },
      h("input", { type: "search", placeholder: "Search tasks", "aria-label": "Search tasks", value: ui.q, "data-k": "fq", oninput: (e) => { ui.q = e.target.value; render(); } }),
      pick("status", "Status", [["", "Any status"], ["Overdue", "Overdue"], ...STATUSES.map((s) => [s, s])]),
      pick("week", "Week", [["", "All weeks"], ...(p.tasks.some((t) => t.from < 1) ? [["0", "Before week 1"]] : []), ...p.weeks.map((w) => [w.n, `Week ${w.n}`])]),
      h("span", { class: "muted small" }, `${f.length} shown`)),
    !f.length ? h("p", { class: "muted" }, "No tasks match these filters.")
      : ui.view === "board" ? board(p, f)
      : weeks.map((n) => { const g = f.filter((t) => t.from === n).sort(order), w = p.weeks[n - 1];
          return h("section", {}, h("div", { class: "sec" }, h("h2", {}, n < 1 ? "Before week 1: access and setup" : w ? `Week ${n}: ${w.title}` : `Week ${n}`), h("span", { class: "small muted" }, n < 1 ? "" : spanText(p, n, n))), listOf(p, g)); })];
}
function board(p, items) {
  return h("div", { class: "board" }, STATUSES.map((s) => {
    const mine = items.filter((t) => t.status === s).sort((a, b) => a.from - b.from || order(a, b));
    return h("div", { class: "lane", ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("over"); }, ondragleave: (e) => e.currentTarget.classList.remove("over"),
      ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove("over"); const t = items.find((x) => x.id === e.dataTransfer.getData("text/plain")); if (t && t.status !== s) setStatus(p, t, s); } },
      h("h3", {}, s, h("span", { class: "muted" }, String(mine.length))),
      mine.map((t) => h("div", { class: "card", draggable: true, ondragstart: (e) => e.dataTransfer.setData("text/plain", t.id) },
        h("a", { href: t.kind === "setup" ? `#/${p.id}/week/1` : `#/${p.id}/week/${clampWeek(p, t.from)}`, onclick: () => ui.open.add(t.id) }, t.title),
        h("div", { class: "small " + (t.late ? "down" : "muted") }, [t.late ? "Overdue" : "", weekName(t), t.owner].filter(Boolean).join(" · ")),
        h("select", { value: t.status, "aria-label": `Status of ${t.title}`, "data-k": "b" + t.id, onchange: (e) => setStatus(p, t, e.target.value) }, STATUSES.map((x) => h("option", { value: x, ...(x === t.status ? { selected: true } : {}) }, x))))));
  }));
}

const extraViews = (p, items) => items.map((b) => (b.task ? view(p, find(p, b.task)) : view(p, b)));
function pageBlog(p) {
  const vs = extraViews(p, p.blogs), done = vs.filter((v) => v.done).length;
  return [head("Blog plan", `One blog a week. ${done} of ${vs.length} published.${p.id === "ipg" ? " Weeks with a Xylem blog use that slot, so there is never a second blog in the same week." : ""}`),
    extraList(p, vs, "blog")];
}
function pageUpdates(p) {
  const vs = extraViews(p, p.updates), done = vs.filter((v) => v.done).length, shared = p.updates.some((u) => u.task);
  return [head("Page Update Updation", `One existing page to improve each week. ${done} of ${vs.length} updated.${shared ? " When the plan already has a task for that page, it is the same task here, so you never do or tick it twice." : ""}`),
    extraList(p, vs, "page")];
}
/* A list of blogs or page updates. Items that are also a plan task show the plan task's tick and status. */
function extraList(p, vs, kind) {
  return h("div", { class: "list" }, vs.map((v) => {
      if (v.kind === kind) return taskRow(p, v, { scope: kind, week: true });
      const b = v.extra, key = kind + v.id, open = ui.open.has(key);
      return h("div", { class: "task" + (v.done ? " isdone" : "") },
        h("div", { class: "top" },
          h("input", { type: "checkbox", class: "tick", checked: v.done, "data-k": "t" + key, "aria-label": `${kind === "blog" ? "Published" : "Updated"}: ${b.title}`, onchange: (e) => { const on = e.target.checked; e.target.checked = v.done; setStatus(p, v, on ? "Done" : v.ticked ? "In progress" : "To do"); } }),
          h("div", {}, h("button", { class: "name", "data-k": "n" + key, "aria-expanded": String(open), onclick: () => { open ? ui.open.delete(key) : ui.open.add(key); render(); } }, b.title), h("div", { class: "small muted" }, kind === "blog" ? b.english : b.page),
            h("div", { class: "meta" }, h("span", {}, h("b", {}, kind === "blog" ? b.type : "Plan task")), h("span", {}, `${weekName(v)} (${v.late ? "was " : ""}due ${fmtDay(v.moved ? v.due : b.date)})`), h("span", {}, v.owner || "No owner yet"), h("span", {}, `${v.ticked}/${v.steps.length} steps`))),
          statusPill(v)),
        open ? h("div", { class: "more" }, kind === "blog" ? blogFacts(p, b) : pageFacts(p, b), h("p", { class: "small muted" }, "This is the plan task ", h("a", { href: `#/${p.id}/week/${clampWeek(p, v.from)}`, onclick: () => ui.open.add(v.id) }, `“${v.title}”`), ". Ticking it here ticks it there too.")) : null);
    }));
}

/* targets */
const fmtVal = (v, unit) => v === null || v === undefined ? "–" : unit === "ctr" ? `${Number(v).toFixed(v && v < 0.1 ? 3 : 2)}%` : unit === "position" ? v.toFixed(1) : v.toLocaleString("en-GB");
function verdict(k, target, v) {
  const n = (target.match(/[\d.]+/g) || []).map(Number); if (!n.length || v === null) return null;
  const ok = k.better === "up" ? v >= Math.min(...n) : v <= Math.max(...n);
  return h("span", { class: "auto " + (ok ? "up" : "down") }, ok ? "✓ Target met" : "✗ Below target");
}
function pageTargets(p) {
  const names = p.kpis[0].targets, latest = fullMonths(p).slice(-1)[0], man = p.store.doc.kpis || {};
  return [head("Targets", ["Search numbers fill in by themselves from the data folder. Type the others yourself.", latest ? ` Latest complete month: ${fmtMonth(latest, true)}.` : ""]),
    h("div", { class: "scroll" }, h("table", {},
      h("thead", {}, h("tr", {}, h("th", {}, "Measure"), h("th", {}, "Start"), h("th", {}, latest ? fmtMonth(latest) : "Latest"), names.map((t) => h("th", {}, `${t.name} (${fmtMonth(t.month)})`)))),
      h("tbody", {}, p.kpis.map((k) => h("tr", {},
        h("td", { class: "wrap" }, k.label, k.note ? h("span", { class: "auto" }, k.note) : null),
        h("td", {}, k.baseline),
        h("td", {}, k.auto ? fmtVal(k.auto[latest], k.unit) : h("span", { class: "muted" }, "–")),
        k.targets.map((t) => { const v = k.auto?.[t.month];
          return h("td", {}, h("div", {}, h("span", { class: "muted" }, "Target "), t.text),
            k.auto ? (v !== undefined ? h("div", {}, h("b", {}, fmtVal(v, k.unit)), verdict(k, t.text, v)) : h("span", { class: "auto" }, "Fills in from data"))
              : h("input", { type: "text", placeholder: "Actual", "aria-label": `${k.label}, ${t.name} actual`, value: man[k.id]?.[t.month] || "", "data-k": `k${k.id}${t.month}`, onchange: (e) => canEdit() ? p.store.set([[["kpis", k.id, t.month], e.target.value.trim() || null]]) : signIn() }));
        })))))),
    p.proof ? h("p", { class: "note plain", style: "margin-top:18px" }, p.proof) : null];
}

/* report */
const fullMonths = (p) => Object.keys(p.report.totals).filter((m) => p.report.totals[m].full);
function delta(now, was, better, label) {
  if (was === null || was === undefined || now === null) return null;
  const pos = better === "down", diff = now - was;
  if (!diff) return h("span", { class: "delta" }, `Same ${label}`);
  const good = pos ? diff < 0 : diff > 0;
  const amount = pos ? `${Math.abs(diff).toFixed(1)} ${good ? "better" : "worse"}` : was ? `${Math.abs(Math.round((diff / was) * 100))}%` : `${Math.abs(diff)}`;
  return h("span", { class: "delta" }, h("span", { class: good ? "up" : "down" }, `${diff > 0 ? "▲" : "▼"} ${amount}`), ` ${label}`);
}
function columns(p, { rows, ref, name }) {
  const box = h("div", { class: "chart" });
  const draw = () => {
    const W = box.clientWidth || 700, H = 220, L = 44, B = 24, T = 14, max = Math.max(...rows.map((r) => r.v), ref ? ref.value : 0), step = nice(max / 4), top = Math.ceil(max / step) * step || 1;
    const y = (v) => T + (H - T - B) * (1 - v / top), band = (W - L) / rows.length, bw = Math.min(24, band * 0.62);
    const s = h("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": name });
    for (let v = 0; v <= top; v += step) s.append(h("line", { x1: L, x2: W, y1: y(v), y2: y(v), stroke: `var(--${v ? "line" : "axis"})` }), h("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, v >= 10000 ? v / 1000 + "K" : v.toLocaleString("en-GB")));
    const every = Math.ceil(52 / band);
    rows.forEach((r, i) => {
      const x = L + band * i + (band - bw) / 2, yy = y(r.v), hgt = y(0) - yy, rad = Math.min(4, hgt);
      const show = (e) => tip(e, r.v.toLocaleString("en-GB") + " " + name.toLowerCase(), r.tip, ref ? `${ref.label}: ${ref.value}` : "");
      s.append(h("g", { tabindex: "0", role: "img", "aria-label": `${r.tip}: ${r.v.toLocaleString("en-GB")}`, onpointermove: show, onpointerleave: hideTip, onfocus: show, onblur: hideTip },
        h("rect", { class: "hit", x: L + band * i, y: T, width: band, height: H - T - B }),
        hgt > 0 ? h("path", { class: "col" + (r.part ? " part" : ""), d: `M${x},${y(0)}V${yy + rad}q0,${-rad} ${rad},${-rad}H${x + bw - rad}q${rad},0 ${rad},${rad}V${y(0)}Z` }) : null));
      if ((rows.length - 1 - i) % every === 0) s.append(h("text", { x: x + bw / 2, y: H - 6, "text-anchor": "middle" }, r.label));
    });
    if (ref) s.append(h("line", { x1: L, x2: W, y1: y(ref.value), y2: y(ref.value), stroke: "var(--ink2)", "stroke-width": 1.5, "stroke-dasharray": "6 4" }));
    box.replaceChildren(s);
  };
  draw.box = box; charts.push(draw);
  return h("div", {}, ref ? h("p", { class: "small muted", style: "margin-bottom:6px" }, `Dashed line: ${ref.label.toLowerCase()}, ${ref.value}`) : null, box,
    h("details", {}, h("summary", {}, "Show as table"), h("div", { class: "scroll", style: "margin-top:8px" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Month"), h("th", { class: "num" }, name))), h("tbody", {}, rows.map((r) => h("tr", {}, h("td", {}, r.tip), h("td", { class: "num" }, r.v.toLocaleString("en-GB")))))))));
}
let charts = [];
const nice = (x) => { const e = 10 ** Math.floor(Math.log10(x || 1)), f = x / e; return Math.max(1, (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e); };
function tip(e, big, ...lines) {
  const t = $("#tip"); t.replaceChildren(h("b", {}, big), ...lines.filter(Boolean).map((l) => h("div", {}, l))); t.hidden = false;
  const r = e.currentTarget.getBoundingClientRect(), x = e.clientX || r.left + r.width / 2, y = e.clientY || r.top;
  t.style.left = Math.min(x + 14, innerWidth - t.offsetWidth - 8) + "px"; t.style.top = Math.max(8, y - t.offsetHeight - 12) + "px";
}
const hideTip = () => { $("#tip").hidden = true; };
const table = (heads, rows) => h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, heads.map((x, i) => h("th", { class: i ? "num" : "" }, x)))), h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c, i) => h("td", { class: i ? "num" : "wrap" }, c)))))));
const shortUrl = (u) => u.replace(/^https?:\/\/[^/]+/, "") || "/";

function pageReport(p, arg) {
  const full = fullMonths(p); if (!full.length) return [head("Report"), h("p", {}, "No complete month in the data folder yet."), dataFiles(p)];
  const m = full.includes(arg) ? arg : full[full.length - 1], R = p.report, t = R.totals[m], pm = monthsBack(m, 1), ym = monthsBack(m, 12);
  const prev = R.totals[pm]?.full ? R.totals[pm] : null, year = R.totals[ym]?.full ? R.totals[ym] : null, d = R.months[m] || {}, b = R.months[pm] || {};
  const pct = (a, z) => Math.round(((a - z) / z) * 100), word = (a, z) => (a === z ? "the same as" : a > z ? `up ${pct(a, z)}% on` : `down ${Math.abs(pct(a, z))}% on`);
  const secs = Object.entries(d.sections || {}).map(([n, s]) => ({ n, s, w: b.sections?.[n] })).sort((x, y) => y.s.impressions - x.s.impressions);
  const swing = prev && b.sections ? secs.filter((x) => x.n !== "Other pages").map((x) => ({ n: x.n, diff: x.s.clicks - (x.w?.clicks || 0) })).sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff))[0] : null;
  const before = new Map((b.queries || []).map((q) => [q[0], q]));
  const moves = (d.queries || []).filter((q) => q[2] >= 20 && before.has(q[0]) && before.get(q[0])[2] >= 20).map((q) => ({ q, was: before.get(q[0]), by: before.get(q[0])[3] - q[3] })).filter((x) => Math.abs(x.by) >= 1);
  const weight = (x) => Math.abs(x.by) * Math.sqrt(x.q[2]), best = (s) => moves.filter((x) => Math.sign(x.by) === s).sort((x, y) => weight(y) - weight(x)).slice(0, 8);
  const mv = (s) => best(s).length ? table(["Search", "Views", "Before", "Now"], best(s).map((x) => [x.q[0], x.q[2].toLocaleString("en-GB"), x.was[3].toFixed(1), x.q[3].toFixed(1)])) : h("p", { class: "muted" }, "No clear movers.");
  const done = all(p).filter((x) => x.done && x.done_at.startsWith(m));
  const top = (kind, label) => { const key = kind + p.id, rows = (d[kind] || []).slice(0, ui.more.has(key) ? 50 : 10);
    return !d[kind] ? null : h("section", {}, h("h2", {}, label), table([kind === "queries" ? "Search" : "Page", "Clicks", "Views", "Position"], rows.map((r) => [kind === "pages" ? h("a", { href: r[0], target: "_blank", rel: "noopener noreferrer" }, shortUrl(r[0])) : r[0], r[1], r[2].toLocaleString("en-GB"), r[3].toFixed(1)])),
      h("button", { class: "link noprint", style: "margin-top:8px", "data-k": "m" + key, onclick: () => { ui.more.has(key) ? ui.more.delete(key) : ui.more.add(key); render(); } }, ui.more.has(key) ? "Show 10" : "Show 50")); };
  const series = (f) => Object.entries(R.totals).map(([k, x]) => ({ label: day(k + "-01").toLocaleDateString("en-GB", { month: "short" }) + (k.endsWith("-01") ? ` ’${k.slice(2, 4)}` : ""), v: x[f], part: !x.full, tip: fmtMonth(k, true) + (x.full ? "" : `, up to ${fmtDay(x.until)}`) }));
  return [head(`Report, ${fmtMonth(m, true)}`, `${p.full_name} · ${p.site} · Google Search in the ${p.country}`,
      h("select", { "aria-label": "Month", "data-k": "rm", onchange: (e) => { location.hash = `#/${p.id}/report/${e.target.value}`; } }, full.slice().reverse().map((x) => h("option", { value: x, ...(x === m ? { selected: true } : {}) }, fmtMonth(x, true)))),
      h("button", { class: "btn", onclick: () => print() }, "Print or save as PDF")),
    h("p", { style: "max-width:74ch;font-size:16.5px;margin-bottom:18px" },
      `${p.name} got ${plural(t.clicks, "click")} from Google in ${fmtMonth(m, true)}`, prev ? `, ${word(t.clicks, prev.clicks)} ${fmtMonth(pm, true)}` : "", year ? ` and ${word(t.clicks, year.clicks)} ${fmtMonth(ym, true)}` : "", ". ",
      prev ? `The site was seen ${t.impressions.toLocaleString("en-GB")} times, ${word(t.impressions, prev.impressions)} the month before. ` : "",
      swing && swing.diff ? `The biggest change in clicks came from ${swing.n.toLowerCase().replace("(revisie)", "pages")} (${swing.diff > 0 ? "+" : "−"}${Math.abs(swing.diff)}).` : ""),
    h("div", { class: "tiles" }, [["Clicks", "clicks", "up"], ["Views (impressions)", "impressions", "up"], ["Click rate", "ctr", "up"], ["Average position", "position", "down"]].map(([l, f, g]) => h("div", { class: "tile" }, h("span", {}, l), h("b", {}, f === "ctr" ? t.ctr.toFixed(2) + "%" : f === "position" ? t.position.toFixed(1) : t[f].toLocaleString("en-GB")),
      prev ? delta(t[f], prev[f], g, `vs ${fmtMonth(pm)}`) : null, year ? delta(t[f], year[f], g, `vs ${fmtMonth(ym)}`) : null))),
    h("section", {}, h("h2", {}, "Clicks per month"), columns(p, { rows: series("clicks"), ref: p.click_target, name: "Clicks" })),
    h("section", {}, h("h2", {}, "Views per month"), columns(p, { rows: series("impressions"), name: "Views" })),
    secs.length ? h("section", {}, h("h2", {}, "Parts of the site"), table(["Part", "Clicks", b.sections ? fmtMonth(pm) : "", "Views", b.sections ? fmtMonth(pm) : "", "Position"].filter(Boolean), secs.map(({ n, s, w }) => [n, s.clicks, b.sections ? w?.clicks ?? 0 : null, s.impressions.toLocaleString("en-GB"), b.sections ? (w?.impressions ?? 0).toLocaleString("en-GB") : null, s.position?.toFixed(1) ?? "–"].filter((x) => x !== null)))) : null,
    b.queries && d.queries ? h("section", { class: "two" }, h("div", {}, h("h2", { class: "sec" }, "Climbed in Google"), mv(1)), h("div", {}, h("h2", { class: "sec" }, "Dropped in Google"), mv(-1))) : null,
    top("queries", "Top searches"), top("pages", "Top pages"),
    h("section", {}, h("h2", {}, `Work finished in ${fmtMonth(m, true)}`), done.length ? h("ul", {}, done.map((x) => h("li", {}, x.title, x.url && /^https?:/.test(x.url) ? [" ", h("a", { href: x.url, target: "_blank", rel: "noopener noreferrer" }, "(link)")] : ""))) : h("p", { class: "muted" }, m < p.start_date.slice(0, 7) ? `The plan starts on ${fmtDay(p.start_date)} ${p.start_date.slice(0, 4)}, so there is nothing to show yet.` : "No tasks were ticked off in this month.")),
    dataFiles(p)];
}
function dataFiles(p) {
  const f = p.report.files, bad = f.filter((x) => !x.ok);
  return h("section", { class: "noprint" }, h("h2", {}, "Data files behind this report"),
    h("p", { class: "muted small" }, `${plural(f.length - bad.length, "file")} read from projects/${p.id}/data${bad.length ? `, ${bad.length} skipped` : ""}. Totals include every click. Searches Google hides for privacy are missing from the search tables.`),
    bad.length ? h("div", { class: "note", style: "margin-top:10px" }, bad.map((x) => h("p", {}, h("b", {}, x.name), " ", x.note))) : null,
    h("details", {}, h("summary", {}, "Show all files"), h("div", { style: "margin-top:8px" }, table(["File", "Used for"], f.map((x) => [x.name, x.note])))));
}

/* playbook, strategy, questions */
function pageLibrary(p, title, sub, arg) {
  const groups = [...new Set(p.library.map((l) => l.group))];
  if (arg && ui.lastRef !== arg) { ui.refs.add(arg); ui.lastRef = arg; setTimeout(() => document.getElementById("ref-" + arg)?.scrollIntoView({ block: "start" })); }
  return [head(title, sub), groups.map((g) => h("section", {}, g === "Strategy" ? null : h("h2", {}, g), p.library.filter((l) => l.group === g).map((l) =>
    h("details", { class: "ref", id: "ref-" + l.id, open: ui.refs.has(l.id) || l.kind === "cards", ontoggle: (e) => { e.target.open ? ui.refs.add(l.id) : ui.refs.delete(l.id); } },
      h("summary", {}, l.kind === "cards" || l.label === "Template" ? l.title : l.label + ": " + l.title, l.when ? h("small", {}, l.when) : null),
      h("div", { class: "in" },
        l.meta ? h("p", { class: "muted" }, l.meta) : null, l.intro ? h("p", { class: "muted" }, l.intro) : null,
        l.kind === "copy" ? [h("div", {}, h("button", { class: "btn", onclick: async (e) => { const b = e.target; try { await navigator.clipboard.writeText(l.lines.join("\n")); b.textContent = "Copied"; } catch { b.textContent = "Select the text and copy it"; } setTimeout(() => (b.textContent = "Copy text"), 2000); } }, "Copy text")), h("pre", {}, l.lines.join("\n"))]
        : l.kind === "list" ? h("ol", {}, l.items.map((x) => h("li", {}, rich(p, x))))
        : l.kind === "table" ? [h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, l.head.map((x) => h("th", {}, x)))), h("tbody", {}, l.rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, c))))))), (l.rules || []).length ? h("ul", { style: "margin:0;padding-left:20px" }, l.rules.map((r) => h("li", {}, r))) : null]
        : h("div", { class: "said" }, l.cards.map((c) => h("div", {}, h("h3", {}, c.title, tag(c.tag)), h("p", {}, c.text))), l.notes.map((n) => h("p", { class: "muted small" }, n))))))))];
}
const tag = (t) => t ? h("span", { class: "tag " + ({ VERIFIED: "v", ASSUMPTION: "a", "ASK ME": "q" }[t] || "") }, ({ VERIFIED: "Verified", ASSUMPTION: "Assumption", "ASK ME": "Needs an answer" }[t] || t)) : null;
function pageQuestions(p) {
  const a = p.store.doc.answers || {}, n = p.questions.filter((q) => a[q.id] || q.answer).length;
  return [head("Open questions", `${n} of ${p.questions.length} answered. The revenue targets stay empty until these are known.`),
    live() ? h("p", { class: "note" }, "Answers are visible to everyone who has the link. Do not type contract values or close rates here if the link is shared outside the company.") : null,
    h("div", { class: "said" }, p.questions.map((q) => h("div", { class: "panel" }, h("label", { class: "wide" }, h("span", { style: "color:var(--ink);font-size:15px;font-weight:600" }, q.text), h("span", {}, `From: ${q.about}`),
      h("textarea", { placeholder: "Your answer", "data-k": "q" + q.id, onchange: (e) => canEdit() ? p.store.set([[["answers", q.id], e.target.value.trim() || null]]) : signIn() }, a[q.id] || q.answer)))))];
}

/* ---------- dialogs ---------- */
function dialog(...kids) { const d = $("#dlg"); d.replaceChildren(...kids); d.showModal(); return d; }
const closeBtn = (t = "Cancel") => h("button", { type: "button", class: "btn", onclick: () => $("#dlg").close() }, t);
function addTask(p, week) {
  if (!canEdit()) return signIn();
  const f = {};
  dialog(h("form", { onsubmit: (e) => { e.preventDefault(); const title = f.t.value.trim(); if (!title) return; const id = "added-" + Date.now().toString(36);
      p.store.set([[["custom", id], { title, week: +f.w.value, owner: f.o.value.trim(), steps: f.s.value.split("\n").map((x) => x.trim()).filter(Boolean) }]]); $("#dlg").close(); } },
    h("h2", {}, `Add a task to ${p.name}`), h("label", {}, "Task", (f.t = h("input", { type: "text", required: true }))),
    h("label", {}, "Week", (f.w = h("select", {}, p.weeks.map((w) => h("option", { value: w.n, ...(w.n === week ? { selected: true } : {}) }, `Week ${w.n} (${spanText(p, w.n, w.n)})`))))),
    h("label", {}, "Owner", (f.o = h("input", { type: "text" }))), h("label", {}, "Steps, one per line (optional)", (f.s = h("textarea", {}))),
    h("div", { class: "row" }, h("button", { class: "btn main" }, "Add task"), closeBtn())));
}
function signIn() {
  render();
  const [own, repo] = site.repo.split("/");
  const url = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({ name: "SEO Command Centre", target_name: own, expires_in: "365", contents: "write" })}`;
  let key, err;
  dialog(h("form", { onsubmit: async (e) => { e.preventDefault(); const v = key.value.trim(), btn = e.target.querySelector(".main"); if (!v) return; btn.disabled = true; err.textContent = "Checking…";
      try {
        // Storing an unused blob is the one harmless call that proves the key can write.
        const r = await fetch(`https://api.github.com/repos/${site.repo}/git/blobs`, { method: "POST", headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${v}` }, body: JSON.stringify({ content: "ok", encoding: "utf-8" }) });
        if (!r.ok) throw new Error(r.status === 401 ? "GitHub does not recognise this key. Copy it again." : `This key cannot save. Check that it covers the repository “${repo}” with Contents: Read and write.`);
        LS.set(TOKEN, v); await whoami(); save.state = "idle"; save.error = ""; $("#dlg").close(); for (const p of Object.values(projects)) { p.store.refresh(); p.store.flush(); } render();
      } catch (x) { err.textContent = x.message === "Failed to fetch" ? "No connection to GitHub." : x.message; btn.disabled = false; } } },
    h("h2", {}, "Sign in to edit"), h("p", {}, "Anyone with the link can look. To tick tasks you need an editing key from the GitHub account that owns this dashboard. You do this once per browser."),
    h("ol", {}, h("li", {}, h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, "Create a key on GitHub")), h("li", {}, "Under Repository access, choose Only select repositories and pick ", h("b", {}, repo), "."), h("li", {}, "Under Permissions, set Contents to Read and write."), h("li", {}, "Generate the key, copy it and paste it here.")),
    h("label", {}, "Editing key", (key = h("input", { type: "password", autocomplete: "off", spellcheck: "false" }))), (err = h("p", { class: "err small", role: "alert" })),
    h("p", { class: "muted small" }, "The key stays in this browser and is only sent to GitHub. Do not use a shared computer."),
    h("div", { class: "row" }, h("button", { class: "btn main" }, "Sign in"), closeBtn())));
}
async function whoami() { try { const r = await fetch("https://api.github.com/user", { headers: gh.head() }); me = r.ok ? (await r.json()).login : null; } catch { me = null; } }

/* ---------- shell ---------- */
const pagesOf = (p) => [["week", "This week"], ["plan", "Full plan"], ["blog", "Blog plan"], ...(p.updates.length ? [["pages", "Page Update Updation"]] : []), ["targets", "Targets"], ["report", "Report"], p.questions.length ? ["strategy", "Strategy"] : ["playbook", "Playbook"], ...(p.questions.length ? [["questions", "Open questions"]] : [])];
function shell(pid, page) {
  const cur = (href) => (href === (pid ? `#/${pid}/${page}` : "#/") ? "page" : null);
  $("#side").replaceChildren(h("div", { class: "brand" }, site.title), h("a", { href: "#/", "aria-current": cur("#/") }, "Both projects"),
    ...Object.values(projects).map((p) => { const pr = progress(all(p)); return h("div", { class: "space" }, h("b", {}, p.name, h("small", {}, `${pr.pct}% done`)), pagesOf(p).map(([k, t]) => h("a", { href: `#/${p.id}/${k}`, "aria-current": cur(`#/${p.id}/${k}`) }, t))); }),
    h("select", { "aria-label": "Go to page", "data-k": "nav", onchange: (e) => { location.hash = e.target.value; } }, h("option", { value: "#/" }, "Both projects"), Object.values(projects).map((p) => h("optgroup", { label: p.name }, pagesOf(p).map(([k, t]) => h("option", { value: `#/${p.id}/${k}`, ...(cur(`#/${p.id}/${k}`) ? { selected: true } : {}) }, `${p.name}: ${t}`))))));
  const s = !live() ? ["", "Preview on this computer. Ticks are saved in this browser only."] : !token() ? ["", "View only"] : save.state === "error" ? ["bad", save.error] : save.state === "busy" ? ["busy", "Saving…"] : ["ok", save.state === "saved" ? "Saved for everyone" : `Signed in${me ? ` as ${me}` : ""}`];
  $("#bar").replaceChildren(h("span", { class: s[0], role: "status" }, h("i", { class: "dot" }), s[1]),
    !live() ? "" : !token() ? h("button", { class: "btn", onclick: signIn }, "Sign in to edit")
      : save.state === "error" ? h("button", { class: "btn", onclick: () => { save.state = "busy"; render(); Object.values(projects).forEach((p) => p.store.flush()); } }, "Retry") : "",
    live() && token() ? h("button", { class: "link", onclick: () => { if (Object.values(projects).some((p) => p.store.pending.length) && !confirm("Some changes are not saved yet. Sign out anyway? They stay in this browser.")) return; LS.set(TOKEN, null); me = null; save.state = "idle"; render(); } }, "Sign out") : "");
}
let lastRoute = "";
function render(background) {
  const active = document.activeElement;
  // Never pull a field away while someone is typing in it; a background refresh can wait for the next render.
  if (background && active && /^(TEXTAREA|INPUT)$/.test(active.tagName) && !["checkbox"].includes(active.type)) { shell(...route().slice(0, 2)); return; }
  const key = active?.dataset?.k, sel = active && "selectionStart" in active && active.type !== "checkbox" ? active.selectionStart : null, y = scrollY;
  const [pid, page, arg] = route(), p = projects[pid];
  if (p) document.body.dataset.project = pid; else delete document.body.dataset.project;
  shell(pid, page); charts = []; hideTip();
  const make = { week: pageWeek, plan: pagePlan, blog: pageBlog, pages: pageUpdates, targets: pageTargets, report: pageReport, questions: pageQuestions,
    playbook: (q, a) => pageLibrary(q, "Playbook", "Briefs and emails to copy, page templates and how-to steps. The weekly tasks link straight to these.", a), strategy: (q, a) => pageLibrary(q, "Strategy", "The thinking behind the plan, from the Money Map.", a) }[page];
  $("#main").replaceChildren(...(p ? make(p, arg) : pageOverview()).flat(Infinity).filter(Boolean));
  charts.forEach((c) => c());
  document.title = p ? `${p.name}: ${pagesOf(p).find(([k]) => k === page)[1]}` : site.title;
  const r = `${pid}/${page}/${arg}`;
  if (r !== lastRoute) { if (lastRoute && !(page === "playbook" && arg)) scrollTo(0, 0); lastRoute = r; }
  else { scrollTo(0, y); if (key) { const el = document.querySelector(`[data-k="${CSS.escape(key)}"]`); el?.focus({ preventScroll: true }); if (sel !== null) try { el.setSelectionRange(sel, sel); } catch { /* not a text field */ } } }
}
function route() {
  const [, pid = "", page = "week", ...rest] = location.hash.split("/");
  const p = projects[pid]; if (!p) return ["", "", ""];
  return [pid, pagesOf(p).some(([k]) => k === page) ? page : "week", decodeURIComponent(rest.join("/"))];
}

async function start() {
  try {
    const get = async (f) => { const r = await fetch(`data/${f}.json`, { cache: "no-cache" }); if (!r.ok) throw new Error(`${f}.json: ${r.status}`); return r.json(); };
    site = await get("site");
    for (const [i, d] of (await Promise.all(site.projects.map((p) => get(p.id)))).entries()) { d.store = new Store(site.projects[i].id, d.state); projects[d.id] = d; }
  } catch (e) { $("#main").replaceChildren(h("p", { class: "note" }, `The dashboard data could not be loaded (${e.message}). Reload the page. If it keeps happening, check the last run on the Actions tab in GitHub.`)); return; }
  if (Object.values(projects).some((p) => p.store.pending.length) && token()) save.state = "busy";
  render();
  addEventListener("hashchange", () => render());
  addEventListener("resize", () => charts.forEach((c) => c()));
  addEventListener("beforeunload", (e) => { if (save.state === "busy" && Object.values(projects).some((p) => p.store.pending.length)) e.preventDefault(); });
  if (live()) {
    if (token()) whoami().then(() => render(true));
    const sync = () => { if (document.visibilityState === "visible") for (const p of Object.values(projects)) { p.store.refresh(); if (save.state !== "error") p.store.flush(); } };
    sync(); addEventListener("visibilitychange", sync); setInterval(sync, 300000);
  }
}
start();
