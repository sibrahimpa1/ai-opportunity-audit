/* Waypoint, the page. All numbers come from scoring.js and engine.js, which match the Python code. */
(function () {
  "use strict";
  const D = window.WAYPOINT, W = WaypointScoring, E = WaypointEngine, V = D.service;
  W.init(D); E.init(D);
  const $ = (s, el) => (el || document).querySelector(s), $$ = (s, el) => [...(el || document).querySelectorAll(s)];

  /* ---------------------------------------------------------------- templates: every value is escaped unless it is markup already */
  class Raw { constructor(s) { this.s = s; } }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const val = (v) => v === null || v === undefined || v === false || v === true ? "" : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(val).join("") : esc(v);
  const h = (parts, ...vals) => new Raw(parts.reduce((out, p, i) => out + p + (i < vals.length ? val(vals[i]) : ""), ""));
  function paint(el, html) {   // keeps the focus on the same control when a view is drawn again
    const a = document.activeElement, key = a && el.contains(a) && a.dataset ? a.dataset.f : null;
    el.innerHTML = val(html);
    if (key) { const again = $$("[data-f]", el).find((x) => x.dataset.f === key); if (again) again.focus({ preventScroll: true }); }
  }

  const num = (v) => (Math.round(v * 10) / 10).toLocaleString("en-US");
  const usd = (v) => (v < 0 ? "\u2212$" : "$") + Math.abs(Math.round(v)).toLocaleString("en-US");
  const k$ = (v) => (v < 0 ? "\u2212$" : "$") + (Math.abs(v) >= 1000 ? num(Math.round(Math.abs(v) / 100) / 10) + "k" : Math.round(Math.abs(v)));
  const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
  const SHORT = { workflow: "Automate", agent: "Agent, person reviews", assist: "AI drafts, person decides", leave: "Leave as is" };
  const DAYS = ["Days 1\u201330", "Days 31\u201360", "Days 61\u201390"];
  const STAGE = ["Today", "Day 30", "Day 60", "Day 90"];
  const FILL = { workflow: 1, agent: 0.75, assist: 0.5, leave: 0 };
  function ball(pick, live) {
    const f = FILL[pick], a = 2 * Math.PI * f, x = 8 + 6 * Math.sin(a), y = 8 - 6 * Math.cos(a);
    const pie = f === 1 ? '<circle cx="8" cy="8" r="6" fill="currentColor"/>' : f ? `<path d="M8 8V2A6 6 0 ${f > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}Z" fill="currentColor"/>` : "";
    return new Raw(`<svg class="ball${live ? " live" : ""}" width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="${esc(SHORT[pick])}"><circle cx="8" cy="8" r="6.4" fill="#fff" stroke="currentColor" stroke-width="1.4"/>${pie}</svg>`);
  }

  /* ---------------------------------------------------------------- state: what people decided (saved, undoable) and what is on screen */
  const KEY = "waypoint.3";
  const fresh = () => ({ user: "alex", edits: {}, settings: JSON.parse(JSON.stringify(D.settings)), adopted: null, published: null, asked: {}, saved: [], sc: {}, log: [] });
  let S = fresh(), A = null, memo = new Map(), undo = [];
  const U = { view: "map", sub: "", step: null, mode: "decide", stage: 0, sort: ["value", -1] };
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  function store() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* private window: the page still works */ } }
  function restore() {
    try {
      const got = JSON.parse(localStorage.getItem(KEY));
      if (got && Object.keys(fresh()).every((k) => k in got) && D.people[got.user]) { S = got; recompute(); inUse(); draft(); }
    } catch (e) { S = fresh(); }
  }
  function recompute() { memo.clear(); A = W.build(D.checked, S.edits, S.settings); }
  const once = (key, f) => { if (!memo.has(key)) memo.set(key, f()); return memo.get(key); };
  const step = (id) => A.steps.find((s) => s.id === id);
  const person = (u) => D.people[u] ? D.people[u].name.split(" ")[0] : V.users[u] ? V.users[u].name : "Service";
  const client = () => D.people[S.user].role === "client";

  function commit(what, change, opts) {
    undo.push(JSON.stringify(S));
    if (undo.length > 50) undo.shift();
    change();
    const o = opts || {}, withdrawn = S.published && !o.keeps;
    if (withdrawn) S.published = null;
    S.log.push({ who: S.user, what: what + (withdrawn ? "; the published report was withdrawn" : "") });
    recompute(); store(); render();
    toast(what + (withdrawn ? ". The published report was withdrawn" : ""), true);
  }
  function goBack() {
    if (!undo.length) return;
    const user = S.user;
    S = JSON.parse(undo.pop()); S.user = user;
    recompute(); store(); render(); toast("Undone");
  }
  let timer;
  function toast(text, canUndo) {
    const t = $("#toast");
    paint(t, h`<span>${text}</span>${canUndo && h`<button data-a="undo">Undo</button>`}`);
    t.classList.add("show"); clearTimeout(timer); timer = setTimeout(() => t.classList.remove("show"), canUndo ? 6000 : 2600);
  }

  /* ---------------------------------------------------------------- plans */
  function full(sc) {   // pins on steps that can't be built any more are dropped
    const ok = new Set(E.candidates(A.steps).map((s) => s.id)), out = E.scenario(sc, S.settings);
    return { ...out, pins: Object.fromEntries(Object.entries(out.pins).filter(([id]) => ok.has(id))) };
  }
  const withDays = (sc) => ({ ...S.settings, sprint_days: sc.sprint_days });
  const inUse = () => once("inuse", () => S.adopted ? E.solve(A.steps, S.settings, full(S.adopted)) : A.roadmap);
  const draft = () => once("draft" + JSON.stringify(S.sc), () => E.plan(A.steps, S.settings, full(S.sc)));
  const risk = (sprints, sc) => once("risk" + JSON.stringify([sprints, sc.horizon, sc.sprint_days]), () => E.simulate(A.steps, sprints, withDays(sc), sc.horizon));
  const sens = (sprints, sc) => once("sens" + JSON.stringify([sprints, sc.horizon]), () => E.sensitivity(A.steps, sprints, S.settings, sc.horizon));
  const stages = () => once("stages", () => E.stages(A.steps, S.settings, inUse().sprints));
  const useSc = () => full(S.adopted || { horizon: full(S.sc).horizon });
  const evaluated = (sprints, sc) => E.evaluate(A.steps, sprints, S.settings, sc);
  function sprintOf(id) { const k = inUse().sprints.findIndex((sp) => sp.includes(id)); return k < 0 ? null : k; }

  /* ---------------------------------------------------------------- what is still open, and who can close it */
  function queue() {
    const items = [];
    A.steps.forEach((s) => {
      if (s.excluded) return;
      const block = s.problems.filter((p) => p.level === "block"), est = s.problems.filter((p) => p.level === "estimate");
      const asked = ["volume", "minutes"].filter((k) => S.asked[s.id + ":" + k]);
      if (block.length) items.push({ s, kind: block[0].text.startsWith("The quoted evidence") ? "evidence" : "number", text: block[0].text, by: "consultant" });
      else if (est.length) items.push({ s, kind: "estimate", by: "client", text: "Nobody gave these numbers." });
      else if (asked.length) items.push({ s, kind: "asked", by: "client", asked, text: "" });
    });
    return items.sort((a, b) => b.s.score.value - a.s.score.value || (a.s.id < b.s.id ? -1 : 1));
  }
  const cite = (ref) => ref.source + ", line " + (ref.line + 1);
  const lineOf = (ref) => D.sources[ref.source].lines[ref.line];
  function basis(s, k) {
    const ref = s[k + "_source"], c = s.confirmed[k];
    if (c === true) return h`<a href="#sources/${ref.source}">${cite(ref)}</a>`;
    if (!c) return h`<span class="warn">Nobody gave this number</span>`;
    return c === "measured" ? "Measured in the client\u2019s systems" : D.people[c].role === "client" ? "Confirmed by " + person(c) : person(c) + "\u2019s assumption";
  }

  /* ---------------------------------------------------------------- header */
  const VIEWS = [["map", "Map"], ["plan", "Plan"], ["report", "Report"], ["delivery", "Delivery"], ["sources", "Sources"], ["settings", "Settings"]];
  function header() {
    const open = $(".demo[open]");
    paint($("#top"), h`<a class="logo" href="#map" aria-label="Waypoint, process map"><svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19 L11 8 L20 14" stroke="#8b97ae" stroke-width="2" fill="none"/><circle cx="4" cy="19" r="3" fill="#14223d"/><circle cx="11" cy="8" r="3" fill="#fff" stroke="#14223d" stroke-width="2"/><circle cx="20" cy="14" r="3" fill="#1c4fc4"/></svg>Waypoint</a>
      <span class="cl">${D.client.name}</span>
      <nav aria-label="Main">${VIEWS.map(([v, t]) => h`<a href="#${v}" ${U.view === v && new Raw('aria-current="page"')}>${t}</a>`)}</nav>
      <div class="tools"><button class="link" data-a="undo" data-f="undo" ${!undo.length && new Raw("hidden")}>Undo</button>
        <details class="demo" ${open && new Raw("open")}><summary>Demo data</summary><div><span>${D.client.name} is a made-up company. The workflow map is sample output, not a live model answer.</span><a href="https://github.com/sibrahimpa1/ai-opportunity-audit">Source on GitHub</a><button class="link" data-a="reset">Start over</button></div></details>
        <label class="vh" for="as">View as</label><select id="as" data-c="user" data-f="user">${Object.keys(D.people).map((u) => h`<option value="${u}" ${S.user === u && new Raw("selected")}>${D.people[u].name}, ${D.people[u].role}</option>`)}</select></div>`);
  }

  /* ---------------------------------------------------------------- map */
  function layout(wf) {   // columns by order of work; unlinked steps fill the emptiest column
    const steps = A.steps.filter((s) => s.workflow === wf.id), ids = new Set(steps.map((s) => s.id)), depth = {}, cell = {};
    steps.forEach(() => steps.forEach((s) => { depth[s.id] = Math.min(2, Math.max(0, ...(s.after || []).filter((d) => ids.has(d)).map((d) => (depth[d] || 0) + 1))); }));
    const linked = new Set(steps.flatMap((s) => (s.after || []).filter((d) => ids.has(d)).concat((s.after || []).length ? [s.id] : [])));
    const at = (lane, c) => (cell[lane + "|" + c] = cell[lane + "|" + c] || []);
    steps.filter((s) => linked.has(s.id)).forEach((s) => at(s.lane, depth[s.id]).push(s));
    steps.filter((s) => !linked.has(s.id)).forEach((s) => { const c = [0, 1, 2].reduce((b, x) => at(s.lane, x).length < at(s.lane, b).length ? x : b, 0); at(s.lane, c).push(s); });
    return { steps, cell: (lane, c) => at(lane, c) };
  }
  function node(s) {
    const load = U.mode === "load", k = sprintOf(s.id), live = load && k !== null && k < U.stage, w = load && stages()[U.stage].steps[s.id];
    const issue = s.excluded ? null : s.problems.some((p) => p.level === "block") ? h`<span class="bad">Blocked</span>` : s.problems.some((p) => p.level === "estimate") ? h`<span class="warn">Unconfirmed</span>` : null;
    const right = load ? (w && h`<span class="${w.wait90 >= 3 ? "bad" : w.wait90 >= 1 ? "warn" : ""}">${w.wait90 >= 0.1 ? "waits " + num(w.wait90) + " d" : "no wait"}</span>`) : issue;
    return h`<button class="node${s.excluded ? " off" : ""}" data-step="${s.id}" data-f="n${s.id}" aria-pressed="${String(U.step === s.id)}">${ball(s.score.pick, live)}<b>${s.name}</b>
      <span class="m">${s.excluded ? h`<span>${s.duplicate_of ? "Same as " + step(s.duplicate_of).name : "Left out"}</span>` : h`<span>${num(s.score.hours)} h a month</span>${right}`}</span></button>`;
  }
  function roleHead(ln) {
    if (U.mode !== "load") return h`${ln}`;
    const r = stages()[U.stage].roles.find((x) => x.role === ln), top = stages()[U.stage].bottleneck === ln && r.use >= 80;
    return r ? h`<span>${ln}</span><small class="${r.use >= 95 ? "bad" : ""}">${r.use}% busy${top && ", bottleneck"}</small><span class="meter"><i class="${r.use >= 95 ? "hot" : r.use >= 80 ? "near" : ""}" style="width:${Math.min(100, r.use)}%"></i></span>` : h`${ln}`;
  }
  const narrow = matchMedia("(max-width:860px)");
  function map() {
    const flows = D.workflows.map((wf) => {
      const L = layout(wf), hrs = L.steps.filter((s) => !s.excluded).reduce((t, s) => t + s.score.hours, 0);
      const body = narrow.matches
        ? h`<div class="routes">${wf.lanes.map((ln) => h`<div class="role">${roleHead(ln)}</div><ul class="steps">${L.steps.filter((s) => s.lane === ln).map((s) => h`<li>${node(s)}</li>`)}</ul>`)}</div>`
        : h`<div class="lanes"><svg class="wires" aria-hidden="true"></svg>${wf.lanes.map((ln) => h`<div class="lane"><div class="role">${roleHead(ln)}</div><div class="track">${[0, 1, 2].map((c) => h`<div class="cell">${L.cell(ln, c).map(node)}</div>`)}</div></div>`)}</div>`;
      return h`<section class="wf" data-wf="${wf.id}"><header><h2>${wf.name}</h2><span>${Math.round(hrs)} h a month</span></header>${body}</section>`;
    });
    paint($("#view"), h`<div class="mapview"><div class="side" id="side"></div><div class="chart"><div class="bar"><h1 class="vh">Process map</h1>
      <div class="seg" role="group" aria-label="Show">${[["decide", "Decisions"], ["load", "Workload"]].map(([m, t]) => h`<button data-a="mode" data-v="${m}" data-f="m${m}" aria-pressed="${String(U.mode === m)}">${t}</button>`)}</div>
      ${U.mode === "load" ? h`<div class="seg" role="group" aria-label="After">${STAGE.map((t, i) => h`<button data-a="stage" data-v="${i}" data-f="s${i}" aria-pressed="${String(U.stage === i)}">${t}</button>`)}</div>`
        : h`<div class="legend">${Object.keys(SHORT).map((k) => h`<span>${ball(k)}${SHORT[k]}</span>`)}</div>`}</div>${flows}</div></div>`);
    const mv = $(".mapview");
    if (!narrow.matches) mv.append($("#side"));
    paint($("#side"), U.step && !narrow.matches ? inspector(step(U.step)) : U.mode === "load" ? workload() : inbox());
    if (!narrow.matches) requestAnimationFrame(wires);
  }
  function wires() {
    $$(".wf").forEach((sec) => {
      const box = $(".lanes", sec), svg = $("svg.wires", sec);
      if (!svg) return;
      const o = box.getBoundingClientRect(), el = (id) => $('[data-step="' + CSS.escape(id) + '"]', sec);
      let p = "";
      A.steps.filter((s) => s.workflow === sec.dataset.wf).forEach((s) => (s.after || []).forEach((d) => {
        const a = el(d), b = el(s.id);
        if (!a || !b) return;
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(), x1 = ra.right - o.left, y1 = ra.top + ra.height / 2 - o.top, x2 = rb.left - o.left, y2 = rb.top + rb.height / 2 - o.top;
        const mx = x2 - 14, dy = y2 - y1, r = Math.min(8, Math.abs(dy) / 2), v = Math.sign(dy);
        p += Math.abs(dy) < 1 ? `<path d="M${x1} ${y1}H${x2}"/>` : `<path d="M${x1} ${y1}H${mx - r}Q${mx} ${y1} ${mx} ${y1 + v * r}V${y2 - v * r}Q${mx} ${y2} ${mx + r} ${y2}H${x2}"/>`;
      }));
      svg.setAttribute("width", o.width); svg.setAttribute("height", o.height);
      svg.innerHTML = `<g fill="none" stroke="#8b97ae" stroke-width="2">${p}</g>`;
    });
  }

  /* ---------------------------------------------------------------- side panel: open items, workload, one step */
  function openBody(q, first) {
    const cls = first ? "btn primary" : "btn";
    const s = q.s, mine = q.by === D.people[S.user].role;
    if (q.kind === "evidence") {
      const e = s.evidence_suggest;
      return h`<p class="bad">The quoted source line doesn\u2019t exist.</p>${mine && e && h`<p class="quote">${e.text}</p><div class="acts"><button class="${cls}" data-a="source" data-id="${s.id}" data-src="${e.source}" data-line="${e.line}">Use ${cite(e)}</button></div>`}`;
    }
    if (q.kind === "number") {
      const k = q.text.startsWith("The volume") ? "volume" : "minutes", g = s[k + "_suggest"], unit = k === "volume" ? " a month" : " minutes";
      return h`<p class="bad">${num(s[k])}${unit} isn\u2019t in the sources.</p>${mine && g && h`<p class="quote">${D.sources[g.source].lines[g.line]}</p><div class="acts"><button class="${cls}" data-a="number" data-id="${s.id}" data-k="${k}" data-v="${g.value}">Use ${num(g.value)}</button></div>`}`;
    }
    const row = mine && ["volume", "minutes"].map((k) => h`<label class="acts"><input type="number" min="0" step="any" style="width:80px" data-c="number" data-id="${s.id}" data-k="${k}" data-f="q${s.id}${k}" value="${s[k]}">${k === "volume" ? "a month" : "minutes each"}</label>`);
    return h`${mine ? row : h`<p>${num(s.volume)} a month, ${num(s.minutes)} minutes each</p>`}<div class="acts">${mine ? h`<button class="${cls}" data-a="confirm" data-id="${s.id}">Confirm</button>` : q.kind === "estimate" && !client() && h`<button class="btn" data-a="assume" data-id="${s.id}">Use as my assumption</button>`}</div>`;
  }
  function openItem(q, i) {
    const s = q.s;
    return h`<li><div class="t"><button class="link" data-step="${s.id}" data-f="q${s.id}">${s.name}</button><span>${usd(s.score.value)} a year</span></div>${openBody(q, i === 0)}</li>`;
  }
  function inbox() {
    const q = queue(), mine = q.filter((x) => x.by === D.people[S.user].role), rest = q.filter((x) => !mine.includes(x)), other = client() ? "alex" : "rita";
    if (!q.length) return h`<div class="ins"><header><h1>Nothing open</h1></header>${client() ? null : S.published ? h`<a href="#report">Report published</a>` : h`<a class="btn primary" style="text-decoration:none;display:inline-block" href="#report">Review the report</a>`}</div>`;
    return h`<div class="ins"><header><h1>${mine.length ? "To settle" : "Nothing for you"}</h1></header>
      ${mine.length > 0 && h`<ul class="queue">${mine.map((x, i) => openItem(x, i))}</ul>`}${rest.length > 0 && h`<header style="padding-top:20px"><h1>With ${person(other)}</h1></header><ul class="queue">${rest.map((x) => openItem(x))}</ul>`}</div>`;
  }
  function workload() {
    const all = stages(), now = all[U.stage], today = all[0];
    const flows = today.streams.map((x, i) => ({ name: step(x.steps[0]).name, was: x.lead90, is: now.streams[i].lead90 })).sort((a, b) => b.was - a.was);
    return h`<div class="ins"><header><h1>${U.stage ? "After " + STAGE[U.stage].toLowerCase() : "Today"}</h1></header>
      <section><h2>Hours a role has for this work</h2><table><thead><tr><th>Role</th><th class="r">Hours</th><th class="r">Today</th>${U.stage > 0 && h`<th class="r">${STAGE[U.stage]}</th>`}</tr></thead><tbody>${now.roles.map((r, i) => h`<tr><td>${r.role}</td><td class="r"><input type="number" min="1" style="width:64px;text-align:right" aria-label="Hours a month, ${r.role}" data-c="staff" data-k="${r.role}" data-f="h${r.role}" value="${r.hours}" ${client() && new Raw("disabled")}></td>
        <td class="r ${today.roles[i].use >= 95 ? "bad" : ""}">${today.roles[i].use}%</td>${U.stage > 0 && h`<td class="r ${r.use >= 95 ? "bad" : ""}">${r.use}%</td>`}</tr>`)}</tbody></table></section>
      <section><h2>9 in 10 done within</h2><table><thead><tr><th>Starts with</th><th class="r">Today</th>${U.stage > 0 && h`<th class="r">${STAGE[U.stage]}</th>`}</tr></thead><tbody>${flows.map((f) => h`<tr><td>${f.name}</td><td class="r nw">${num(f.was)} days</td>${U.stage > 0 && h`<td class="r nw">${num(f.is)} days</td>`}</tr>`)}</tbody></table></section></div>`;
  }
  function numbers(s) {
    const sc = useSc(), rows = sens(inUse().sprints, sc);
    return ["volume", "minutes"].map((k) => {
      const r = E.span(s, k), row = rows.find((x) => x.kind === k && x.steps.includes(s.id)), asked = S.asked[s.id + ":" + k];
      const field = (part, v, t) => h`<input type="number" min="0" step="any" aria-label="${t}, ${k === "volume" ? "items a month" : "minutes each"}" data-c="${part}" data-id="${s.id}" data-k="${k}" data-f="${part}${s.id}${k}" value="${Math.round(v * 10) / 10}">`;
      return h`<span>${k === "volume" ? "Items a month" : "Minutes each"}</span>${field("lo", r[0], "Low")}${field("number", r[1], "Expected")}${field("hi", r[2], "High")}
        <span class="src">${basis(s, k)}${row && row.breakeven > 0 && h`. Pays back above ${num(row.breakeven)}`}${asked ? ". Asked " + person("rita") : !client() && s.confirmed[k] !== "rita" && s.confirmed[k] && h`. <button class="link" data-a="ask" data-id="${s.id}" data-k="${k}">Ask ${person("rita")}</button>`}</span>`;
    });
  }
  function inspector(s) {
    const sc = s.score, k = sprintOf(s.id), q = queue().find((x) => x.s === s), edits = S.edits[s.id] || {}, w = S.settings.weights, apis = s.systems.map((t) => D.tools[t].api);
    const fixed = s.problems.filter((p) => p.level === "fixed");
    const parts = [["Decision", { rule: 1, extract: 0.7, judgement: 0 }[s.decision], w.decision, { rule: "by rule", extract: "reading", judgement: "judgement" }[s.decision]], ["Input", { structured: 1, semi: 0.6, unstructured: 0.4 }[s.inputs], w.inputs, { structured: "structured", semi: "partly structured", unstructured: "free text" }[s.inputs]],
      ["Systems", apis.every(Boolean) ? 1 : apis.some(Boolean) ? 0.5 : 0, w.systems, s.systems.map((t) => t + (D.tools[t].api ? "" : " (no API)")).join(", ")], ["Volume", s.volume >= 100 ? 1 : s.volume >= 50 ? 0.7 : s.volume >= 20 ? 0.4 : 0.1, w.volume, num(s.volume) + " a month"]];
    return h`<div class="ins"><header><div class="row"><span>${s.id}, ${s.lane}</span><button class="x" data-a="close" data-f="close">Close</button></div><h1>${s.name}</h1></header>
      ${q && h`<section class="open">${openBody(q, true)}</section>`}
      <section><div class="rec">${ball(sc.pick)}<div><b>${D.picks[sc.pick].label}</b><p>${sc.why}</p></div></div>
        <dl class="kv">${sc.pick !== "leave" && h`<dt>Saves</dt><dd>${num(sc.saved)} of ${num(sc.hours)} h a month</dd><dt>Worth</dt><dd>${usd(sc.value)} a year</dd><dt>Build</dt><dd>${sc.days} days, ${usd(sc.build)}</dd><dt>Runs at</dt><dd>${usd(sc.run)} a year</dd><dt>Pays back in</dt><dd>${sc.payback ? num(sc.payback) + " months" : "never"}</dd><dt>Planned</dt><dd>${k === null ? "No" : DAYS[k]}</dd>`}<dt>Risk</dt><dd>${sc.risk}</dd></dl></section>
      <section><h2>Numbers</h2><div class="nums"><span></span><span class="hd r">Low</span><span class="hd r">Expected</span><span class="hd r">High</span>${numbers(s)}</div></section>
      ${s.source && h`<section><h2>Evidence</h2><p class="quote">${lineOf(s.source)}</p><p class="src" style="margin-top:4px"><a href="#sources/${s.source.source}">${cite(s.source)}</a></p></section>`}
      ${fixed.length > 0 && h`<section><h2>Corrected from the sources</h2><ul class="checks">${fixed.map((p) => h`<li>${p.text}</li>`)}</ul></section>`}
      <section><h2>Fit ${sc.fit} of 100</h2><div class="fit">${parts.map((p) => h`<span>${p[0]}</span><span class="mute">${p[3]}</span><span>${Math.round(p[1] * p[2])}/${p[2]}</span>`)}</div></section>
      ${!client() && h`<section><details class="more" ${s.override && new Raw("open")}><summary>Change the recommendation</summary><form data-s="override" data-id="${s.id}"><label class="vh" for="op">Recommendation</label><select id="op" name="pick">${Object.keys(D.picks).map((x) => h`<option value="${x}" ${x === sc.pick && new Raw("selected")}>${D.picks[x].label}</option>`)}</select>
        <label class="vh" for="ow">Reason, shown in the report</label><textarea id="ow" name="why" rows="2" maxlength="300" placeholder="Reason, shown in the report">${s.override ? s.override[1] : ""}</textarea><div class="acts"><button class="btn primary">Save</button>${s.override && h`<button type="button" class="btn" data-a="rule" data-id="${s.id}">Back to the rule</button>`}</div></form></details></section>
      ${!s.duplicate_of && h`<section><button class="btn" data-a="exclude" data-id="${s.id}">${edits.exclude ? "Bring back" : "Leave out of the audit"}</button></section>`}`}</div>`;
  }
  let opener = null;
  function drawer() {
    const el = $("#drawer"), show = U.step && step(U.step) && (U.view !== "map" || narrow.matches), was = el.hidden;
    el.hidden = !show;
    if (show) { paint(el, inspector(step(U.step))); if (was) { el.scrollTop = 0; $(".x", el).focus({ preventScroll: true }); } } else { el.innerHTML = ""; if (!was && opener) { const f = $$("[data-f]").find((x) => x.dataset.f === opener); if (f) f.focus({ preventScroll: true }); } }
  }

  /* ---------------------------------------------------------------- plan */
  const planTabs = () => h`<div class="seg" role="group" aria-label="Show">${[["", "Roadmap"], ["steps", "Steps"]].map(([v, t]) => h`<button data-a="go" data-v="#plan${v && "/" + v}" data-f="t${v}" aria-pressed="${String(U.sub === v)}">${t}</button>`)}</div>`;
  const maxBudget = () => Math.ceil(E.candidates(A.steps).reduce((t, s) => t + s.score.build, 0) / 500) * 500;
  function limits() {
    const sc = full(S.sc), top = maxBudget(), b = sc.budget === null ? top : Math.min(top, sc.budget);
    const seg = (key, opts) => h`<div class="seg" role="group" aria-label="${key}">${opts.map(([v, t]) => h`<button data-a="limit" data-k="${key}" data-v="${v}" data-f="${key}${v}" aria-pressed="${String(String(sc[key]) === String(v))}">${t}</button>`)}</div>`;
    const stepper = (key, v, min, text) => h`<div class="stepper"><button class="btn" data-a="bump" data-k="${key}" data-v="-1" data-f="${key}-" aria-label="Less" ${v <= min && new Raw("disabled")}>\u2212</button><input type="text" readonly tabindex="-1" aria-label="${text}" value="${v}"><button class="btn" data-a="bump" data-k="${key}" data-v="1" data-f="${key}+" aria-label="More">+</button></div>`;
    return h`<div><label for="bud">Budget <output id="budout">${sc.budget === null ? "no limit" : usd(sc.budget)}</output></label><input type="range" id="bud" data-f="bud" min="0" max="${top}" step="500" value="${b}"></div>
      <div><div class="lb">Build days in 30 days</div>${stepper("sprint_days", sc.sprint_days, 1, "Build days")}</div>
      <div><div class="lb">Changes for one team in 30 days</div>${stepper("team_limit", sc.team_limit, 1, "Changes")}</div>
      <div><div class="lb">Highest risk</div>${seg("max_risk", [["low", "Low"], ["medium", "Medium"], ["high", "High"]])}</div>
      <div><div class="lb">Count returns over</div>${seg("horizon", [[12, "12 mo"], [24, "24 mo"], [36, "36 mo"]])}</div>
      <div><div class="lb">Plan on</div>${seg("stance", [["expected", "Expected"], ["cautious", "Cautious"]])}</div>
      <button class="link" data-a="clear" ${!Object.keys(S.sc).length && new Raw("hidden")}>Reset limits</button>`;
  }
  function why(r) {
    const H = full(S.sc).horizon;
    if (r.why === "out") return "Kept out by you";
    if (r.why === "risk") return "Above the risk limit";
    if (r.why === "fit") return "Doesn\u2019t fit the limits";
    if (r.why === "return") return r.months ? `Pays back in ${plural(r.months, "month")}, not ${H}` : "Costs more to run than it saves";
    return r.displaces.length ? `Would push out ${r.displaces.map((i) => step(i).name).join(", ")}` : `Would delay the others, ${usd(r.loss)} less`;
  }
  const pinSelect = (id) => { const v = full(S.sc).pins[id]; return h`<select class="${v !== undefined ? "set" : ""}" aria-label="When to build ${step(id).name}" data-c="pin" data-id="${id}" data-f="p${id}">${[["", "Best time"], [0, "Days 1\u201330"], [1, "Days 31\u201360"], [2, "Days 61\u201390"], ["in", "Must have"], ["out", "Keep out"]].map(([x, t]) => h`<option value="${x}" ${String(v === undefined ? "" : v) === String(x) && new Raw("selected")}>${t}</option>`)}</select>`; };
  function card(id, note) {
    const s = step(id);
    return h`<div class="card" draggable="true" data-drag="${id}"><div class="h">${ball(s.score.pick)}<button class="link" data-step="${id}" data-f="c${id}">${s.name}</button></div>${note && h`<div class="mute">${note}</div>`}<div class="f"><span>${s.score.days} days, ${k$(s.score.value)} a year</span>${pinSelect(id)}</div></div>`;
  }
  const shape = (R) => JSON.stringify(R.sprints.map((x) => [...x].sort()));
  function planBar() {
    const P = draft(), same = P.feasible && shape(inUse()) === shape(P);
    paint($("#planbar"), h`<h1>Plan</h1>${planTabs()}${P.feasible && h`<div class="end">${S.saved.length < 3 && !same && h`<button class="btn" data-a="save" data-f="save">Keep to compare</button>`}${!client() && h`<button class="btn primary" data-a="adopt" data-f="adopt" ${same && new Raw("disabled")}>${same ? "In use" : "Use this plan"}</button>`}</div>`}`);
  }
  function compare(P, sc) {
    const use = inUse(), same = shape(use) === shape(P);
    const line = (name, sprints, act, cls) => {
      const e = evaluated(sprints, sc), r = risk(sprints, sc);
      return { net: e.net, html: (base) => h`<tr class="${cls || ""}"><td>${name}</td><td class="r"><span class="${cls ? "big" : ""}">${usd(e.net)}</span>${base !== null && e.net !== base && h`<div class="${e.net > base ? "good" : "bad"}">${e.net > base ? "+" : ""}${usd(e.net - base)}</div>`}</td><td class="r nw">${k$(r.p10)} to ${k$(r.p90)}</td><td class="r">${r.positive}%</td><td class="r">${usd(e.cost)}</td><td class="r">${num(e.hours)}</td>${S.saved.length > 0 && h`<td class="r nw">${act}</td>`}</tr>` };
    };
    const inuse = line("Plan in use", use.sprints, null);
    const saved = S.saved.map((x, i) => line(x.name, E.solve(A.steps, S.settings, full(x.sc)).sprints, h`<button class="link" data-a="open" data-v="${i}">Open</button> &nbsp;<button class="link" data-a="unsave" data-v="${i}">Remove</button>`));
    const now = line("This plan", P.sprints, null, "now");
    return h`<div class="panel tw"><table class="cmp"><thead><tr><th><span class="vh">Plan</span></th><th class="r">Net return, ${sc.horizon} months</th><th class="r">8 in 10 runs</th><th class="r">Pays off</th><th class="r">Build cost</th><th class="r">Hours a month</th>${S.saved.length > 0 && h`<th><span class="vh">Saved plan</span></th>`}</tr></thead><tbody>${now.html(same ? null : inuse.net)}${saved.map((x) => x.html(null))}${!same && inuse.html(null)}</tbody></table></div>`;
  }
  const chartWidth = () => { const w = $("#res").clientWidth; return Math.max(240, Math.floor((narrow.matches ? w : (w - 20) / 2) - 34)); };
  function histogram(r) {
    if (!r.hist.length) return null;
    const Wd = chartWidth(), H = 170, L = 6, B = 24, w = (Wd - 2 * L) / 24, top = Math.max(...r.hist.map((b) => b.n)), lo = r.hist[0].from, st = (r.hist[23].from - lo) / 23, X = (v) => L + (v - lo) / st * w, y = (n) => H - B - (H - B - 26) * n / top;
    const mark = (v, t, a) => `<path d="M${X(v)} 20V${H - B}" stroke="#14223d" stroke-dasharray="2 3"/><text class="k" x="${X(v)}" y="13" text-anchor="${a}">${t}</text>`;
    return new Raw(`<svg viewBox="0 0 ${Wd} ${H}" width="${Wd}" role="img" aria-label="Returns from ${esc(usd(r.p10))} to ${esc(usd(r.p90))} in 8 of 10 runs, middle ${esc(usd(r.p50))}">${r.hist.map((b, i) => `<rect x="${L + i * w + 1}" y="${y(b.n)}" width="${w - 2}" height="${H - B - y(b.n)}" fill="${b.from + st / 2 >= r.p10 && b.from + st / 2 <= r.p90 ? "#1c4fc4" : "#b9c8ee"}"><title>${esc(usd(b.from))} to ${esc(usd(b.from + st))}: ${b.n} of ${D.engine.draws} runs</title></rect>`).join("")}
      <path d="M${L} ${H - B}H${Wd - L}" stroke="#8b97ae"/>${lo < 0 && r.hist[23].from > 0 ? `<path d="M${X(0)} 26V${H - B}" stroke="#b42318"/><text x="${X(0)}" y="${H - 7}" text-anchor="middle">$0</text>` : `<text x="${L}" y="${H - 7}">${esc(k$(lo))}</text>`}<text x="${Wd - L}" y="${H - 7}" text-anchor="end">${esc(k$(lo + 24 * st))}</text>${mark(r.p10, esc(k$(r.p10)), "middle")}${mark(r.p50, esc(k$(r.p50)), "middle")}${mark(r.p90, esc(k$(r.p90)), "middle")}</svg>`);
  }
  function budgetCurve(P, sc) {
    const F = P.frontier, Wd = chartWidth(), H = 170, L = 44, B = 24, mx = Math.max(1, F[F.length - 1].budget, P.cost), my = Math.max(1, ...F.map((p) => p.net), P.net), X = (v) => L + (Wd - L - 14) * v / mx, Y = (v) => H - B - (H - B - 14) * Math.max(0, v) / my;
    const path = F.map((p, i) => i ? `H${X(p.budget)}V${Y(p.net)}` : `M${X(p.budget)} ${Y(p.net)}`).join("");
    return new Raw(`<svg viewBox="0 0 ${Wd} ${H}" width="${Wd}" role="group" aria-label="Net return at each budget"><path d="M${L} ${H - B}H${Wd - 14}" stroke="#8b97ae"/>${[0.5, 1].map((f) => `<path d="M${L} ${Y(my * f)}H${Wd - 14}" stroke="#e9edf3"/><text x="${L - 6}" y="${Y(my * f) + 4}" text-anchor="end">${esc(k$(my * f))}</text>`).join("")}
      <path d="${path}" fill="none" stroke="#8b97ae" stroke-width="2"/>${F.slice(1).map((p, i) => `<circle class="pt" tabindex="0" role="button" data-a="budget" data-v="${p.budget}" data-f="b${i}" cx="${X(p.budget)}" cy="${Y(p.net)}" r="5" fill="#fff" stroke="#46536d" stroke-width="2" style="cursor:pointer" aria-label="Budget ${esc(usd(p.budget))}: ${esc(usd(p.net))}"><title>${esc(usd(p.budget))} buys ${esc(plural(p.steps, "step"))}, ${esc(usd(p.net))} net</title></circle>`).join("")}
      <circle cx="${X(P.cost)}" cy="${Y(P.net)}" r="6" fill="#1c4fc4"/>${[0, 0.5, 1].map((f) => `<text x="${X(mx * f)}" y="${H - 7}" text-anchor="${f === 1 ? "end" : "middle"}">${esc(k$(mx * f))}</text>`).join("")}</svg>`);
  }
  const RELAX = { budget: () => "$5,000 more budget", sprint_days: () => "2 more build days", team_limit: () => "1 more change per team", max_risk: (r) => r.by === "high" ? "High risk allowed" : "Medium risk allowed" };
  const BASIS = { quoted: "quoted", hedged: "quoted as \u201cabout\u201d", client: "confirmed", assumed: "assumed", estimate: "not confirmed", measured: "measured", range: "range set by hand" };
  function nameOf(r) {
    if (r.kind === "rate") return ["Hourly rate", `${usd(r.lo)} to ${usd(r.hi)}`];
    if (r.kind === "overrun") return ["Build time", "from faster than planned to well over"];
    if (r.kind === "share") return [D.picks[r.key.split(":")[1]].label, `automates ${Math.round(r.lo * 100)}% to ${Math.round(r.hi * 100)}%`];
    return [step(r.steps[0]).name + (r.steps.length > 1 ? " and " + (r.steps.length - 1) + " more" : ""), `${num(r.lo)} to ${num(r.hi)} ${r.kind === "volume" ? "a month" : "minutes"}, ${BASIS[r.basis]}`];
  }
  const askCell = (r) => { const id = r.steps[0], key = id + ":" + r.kind, c = step(id).confirmed[r.kind]; return S.asked[key] ? h`<span class="mute">Asked ${person("rita")}</span>` : client() || c === "rita" ? null : h`<button class="btn" data-a="ask" data-id="${id}" data-k="${r.kind}">Ask ${person("rita")}</button>`; };
  function drivers(P, sc) {
    const rows = sens(P.sprints, sc), seen = {}, flips = rows.filter((r) => r.flips && !seen[r.steps[0]] && (seen[r.steps[0]] = true)), top = rows.filter((r) => r.in_plan).slice(0, 8), mx = Math.max(1, ...top.map((r) => Math.max(r.mid - r.low, r.high - r.mid)));
    return h`${flips.length > 0 && h`<section class="panel"><h2>Numbers that could change the plan</h2><div class="tw"><table><thead><tr><th>Number</th><th class="r">Now</th><th class="r">Worth building above</th><th class="r">Could be</th><th></th></tr></thead><tbody>${flips.map((r) => h`<tr><td><button class="link" data-step="${r.steps[0]}" data-f="k${r.key}">${nameOf(r)[0]}</button><div class="src">${r.kind === "volume" ? "items a month" : "minutes each"}, ${BASIS[r.basis]}</div></td><td class="r">${num(r.value)}</td><td class="r">${num(r.breakeven)}</td><td class="r nw">${num(r.lo)} to ${num(r.hi)}</td><td class="r">${askCell(r)}</td></tr>`)}</tbody></table></div></section>`}
      ${top.length > 0 && h`<section class="panel"><h2>What the return depends on</h2><div class="torn"><span class="hd">Number</span><span class="hd sw">Return if it is low or high</span><span class="hd" style="justify-content:flex-end">Worst case</span><span class="hd" style="justify-content:flex-end">Best case</span>${top.map((r) => {
        const [a, b] = nameOf(r), dn = r.low - r.mid, up = r.high - r.mid, ask = r.kind === "volume" || r.kind === "minutes";
        return h`<div class="nm">${ask ? h`<button class="link" data-step="${r.steps[0]}" data-f="v${r.key}" title="${a}">${a}</button>` : h`<b>${a}</b>`}<span>${b}</span></div><div class="sw"><div class="swing"><i class="neg" style="right:50%;width:${-dn / mx * 50}%"></i><i style="left:50%;width:${up / mx * 50}%"></i><u style="left:50%"></u></div></div><div style="justify-content:flex-end">${usd(dn)}</div><div style="justify-content:flex-end">+${usd(up)}</div>`;
      })}</div></section>`}`;
  }
  function results() {
    const sc = full(S.sc), P = draft();
    if (!P.feasible) return h`<div class="panel empty"><h1>No plan fits these limits</h1><p>The steps you fixed need more budget, more build days or a different sprint.</p><button class="btn primary" data-a="unpin">Unfix the steps</button></div>`;
    const blocked = A.steps.filter((s) => !s.excluded && s.score.pick !== "leave" && s.problems.some((p) => p.level === "block"));
    return h`${compare(P, sc)}
      <div class="board">${P.sprints.map((sp, k) => h`<section class="col" data-drop="${k}"><header><b>${DAYS[k]}</b><span class="mute">${num(P.used[k])} of ${num(sc.sprint_days)} days</span></header><span class="meter"><i style="width:${100 * P.used[k] / sc.sprint_days}%"></i></span>${sp.length ? sp.map((id) => card(id)) : h`<p class="mute" style="font-size:13px">Nothing planned</p>`}</section>`)}
        <section class="col out" data-drop="out"><header><b>Left out</b></header><div class="list">${blocked.map((s) => h`<div class="card"><div class="h">${ball(s.score.pick)}<button class="link" data-step="${s.id}" data-f="c${s.id}">${s.name}</button></div><div class="bad">Blocked until its source is settled</div></div>`)}${P.left_out.map((r) => card(r.step, why(r)))}</div></section></div>
      <div class="two"><section class="panel"><h2>Return at each budget</h2>${budgetCurve(P, sc)}<div class="relax">${P.relax.filter((r) => r.adds > 0).map((r) => h`<span>${RELAX[r.limit](r)}: <b>+${usd(r.adds)}</b></span>`)}</div></section>
        <section class="panel"><h2>Range of outcomes, ${sc.horizon} months</h2>${histogram(risk(P.sprints, sc))}</section></div>
      ${drivers(P, sc)}`;
  }
  const COLS = [["name", "Step"], ["lane", "Team"], ["hours", "Hours", 1], ["saved", "Saved", 1], ["value", "Value a year", 1], ["build", "Build", 1], ["payback", "Payback", 1], ["fit", "Fit", 1], ["risk", "Risk"], ["sprint", "Planned"]];
  function field(s, k) { return k === "name" || k === "lane" ? s[k] : k === "sprint" ? (sprintOf(s.id) === null ? 9 : sprintOf(s.id)) : k === "risk" ? { low: 0, medium: 1, high: 2 }[s.score.risk] : k === "payback" ? (s.score.payback === null ? 1e9 : s.score.payback) : s.score[k]; }
  function status(s) { const k = sprintOf(s.id); return s.score.pick === "leave" ? "Leave as is" : s.problems.some((p) => p.level === "block") ? h`<span class="bad">Blocked</span>` : k === null ? "No" : DAYS[k]; }
  function stepsTable() {
    const [key, dir] = U.sort, rows = A.steps.filter((s) => !s.excluded).sort((a, b) => { const x = field(a, key), y = field(b, key); return (x < y ? -1 : x > y ? 1 : 0) * dir || (a.id < b.id ? -1 : 1); });
    return h`<div class="page"><div class="bar"><h1>Plan</h1>${planTabs()}<div class="end"><button class="btn" data-a="csv">Export CSV</button></div></div><div class="panel tw"><table><thead><tr>${COLS.map(([k, t, r]) => h`<th class="${r ? "r" : ""}" ${key === k && new Raw(`aria-sort="${dir > 0 ? "ascending" : "descending"}"`)}><button data-a="sort" data-v="${k}" data-f="o${k}">${t}${key === k && (dir > 0 ? " \u2191" : " \u2193")}</button></th>`)}</tr></thead><tbody>${rows.map((s) => h`<tr><td style="min-width:240px"><span style="display:flex;gap:8px">${ball(s.score.pick)}<button class="link" data-step="${s.id}" data-f="r${s.id}">${s.name}</button></span></td><td>${s.lane}</td><td class="r">${num(s.score.hours)}</td>${s.score.pick === "leave" ? h`<td></td><td></td><td></td>` : h`<td class="r">${num(s.score.saved)}</td><td class="r">${usd(s.score.value)}</td><td class="r">${usd(s.score.build)}</td>`}<td class="r nw">${s.score.payback ? num(s.score.payback) + " mo" : s.score.pick === "leave" ? "" : "never"}</td><td class="r">${s.score.fit}</td><td>${s.score.risk}</td><td class="nw">${status(s)}</td></tr>`)}</tbody></table></div></div>`;
  }
  function planView() {
    if (U.sub === "steps") return paint($("#view"), stepsTable());
    if (!$("#limits")) $("#view").innerHTML = val(h`<div class="page"><div class="bar" id="planbar"></div><div class="plan"><div class="limits" id="limits"></div><div class="res" id="res"></div></div></div>`);
    planBar(); paint($("#limits"), limits()); paint($("#res"), results());
  }
  let wait;
  function budgetTo(v) {
    const top = maxBudget();
    if (v >= top) delete S.sc.budget; else S.sc.budget = v;
    $("#budout").textContent = v >= top ? "no limit" : usd(v);
    $("#res").classList.add("stale"); clearTimeout(wait);
    wait = setTimeout(() => { store(); $("#res").classList.remove("stale"); planBar(); paint($("#res"), results()); }, 60);
  }
  function csv() {
    const cell = (v) => { v = v === null || v === undefined ? "" : v; if (typeof v === "string" && /^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\r\n]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : v; };
    const rows = [["Step", "Name", "Team", "Recommendation", "Risk", "Hours a month", "Hours saved", "Value a year", "Build days", "Build cost", "Running cost a year", "Payback months", "Sprint", "Reason"]];
    A.steps.filter((s) => !s.excluded).forEach((s) => { const c = s.score, k = sprintOf(s.id); rows.push([s.id, s.name, s.lane, D.picks[c.pick].label, c.risk, c.hours, c.saved, c.value, c.days, c.build, c.run, c.payback, k !== null ? k + 1 : s.problems.some((p) => p.level === "block") ? "Blocked" : c.pick === "leave" ? "Leave" : "Not planned", c.why]); });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv" }));
    a.download = "opportunities.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------------------------------------------------------------- report */
  function report() {
    const open = queue().filter((q) => q.kind !== "asked"), use = inUse(), sc = useSc(), e = evaluated(use.sprints, sc), r = risk(use.sprints, sc), planned = use.sprints.flat().map(step);
    if (client() && !S.published) {
      const mine = open.filter((q) => q.by === "client").length;
      return paint($("#view"), h`<div class="empty"><h1>No report yet</h1><p>${mine ? plural(mine, "step needs", "steps need") + " your numbers first." : person("alex") + " is still working on it."}</p>${mine > 0 && h`<a href="#map">Confirm the numbers</a>`}</div>`);
    }
    const live = A.steps.filter((s) => !s.excluded), top = [...planned].sort((a, b) => b.score.value - a.score.value).slice(0, 5), people = live.filter((s) => s.score.pick === "assist"), leave = live.filter((s) => s.score.pick === "leave");
    const later = live.filter((s) => s.score.pick !== "leave" && !planned.includes(s)), months = e.value > e.run ? e.cost / (e.value - e.run) * 12 : null;
    paint($("#view"), h`<div class="page"><div class="bar" style="max-width:820px;margin-inline:auto"><h1 class="vh">Report</h1><b>${S.published ? "Published" : "Draft"}</b>${open.length > 0 && h`<a href="#map">${plural(open.length, "step")} to settle</a>`}<div class="end"><button class="btn" data-a="print">Print</button>${!client() && !S.published && h`<button class="btn primary" data-a="publish" ${open.length > 0 && new Raw("disabled")}>Publish to ${person("rita")}</button>`}</div></div>
      <article class="doc"><h1>${D.client.name}: where to automate first</h1><p class="by">${D.people.alex.name} for ${D.people.rita.name}</p><p>${D.summary}</p>
      <dl class="facts"><div><dt>Hours back a month</dt><dd>${num(e.hours)}</dd></div><div><dt>Worth a year</dt><dd>${usd(e.value)}</dd></div><div><dt>Build cost</dt><dd>${usd(e.cost)}</dd></div><div><dt>Pays back in</dt><dd>${months ? num(months) + " months" : "never"}</dd></div></dl>
      <p>Over ${sc.horizon} months the plan should return ${usd(r.p50)} after its costs. In 8 of 10 simulated outcomes it returns between ${usd(r.p10)} and ${usd(r.p90)}.</p>
      <h2>Roadmap</h2><table><tbody>${use.sprints.map((sp, k) => h`<tr><td class="nw" style="width:120px"><b>${DAYS[k]}</b></td><td>${sp.length ? sp.map((id) => h`<div>${step(id).name}</div>`) : h`<span class="mute">Nothing planned</span>`}</td></tr>`)}${later.length > 0 && h`<tr><td><b>Not planned</b></td><td>${later.map((s) => h`<div>${s.name}</div>`)}</td></tr>`}</tbody></table>
      <h2>Largest savings</h2><div class="tw"><table><thead><tr><th>Step</th><th>Solution</th><th class="r">Hours a month</th><th class="r">Worth a year</th><th class="r">Pays back in</th></tr></thead><tbody>${top.map((s) => h`<tr><td><button class="link" data-step="${s.id}" data-f="d${s.id}">${s.name}</button></td><td>${D.picks[s.score.pick].label}${s.override && h`<div class="mute">${s.override[1]}</div>`}</td><td class="r">${num(s.score.saved)}</td><td class="r">${usd(s.score.value)}</td><td class="r nw">${s.score.payback ? num(s.score.payback) + " mo" : ""}</td></tr>`)}</tbody></table></div>
      ${people.length > 0 && h`<h2>A person still decides</h2><table><tbody>${people.map((s) => h`<tr><td style="width:44%">${s.name}</td><td class="mute">${s.score.why.replace(/^A person must decide: (\w)/, (m, c) => c.toUpperCase())}</td></tr>`)}</tbody></table>`}
      ${leave.length > 0 && h`<h2>Leave as is</h2><table><tbody>${leave.map((s) => h`<tr><td style="width:44%">${s.name}</td><td class="mute">${s.score.why}</td></tr>`)}</tbody></table>`}
      <h2>Where the numbers come from</h2><div class="tw"><table><thead><tr><th>Step</th><th class="r">Items a month</th><th>Source</th><th class="r">Minutes</th><th>Source</th></tr></thead><tbody>${live.map((s) => h`<tr><td>${s.name}</td>${["volume", "minutes"].map((k) => h`<td class="r">${num(s[k])}</td><td>${basis(s, k)}</td>`)}</tr>`)}</tbody></table></div></article></div>`);
  }

  /* ---------------------------------------------------------------- delivery */
  const day = (w) => { const d = new Date(w + "T00:00:00Z"); return d.getUTCDate() + " " + d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" }); };
  function spark(ws) {
    const Wd = 240, H = 56, mx = Math.max(...ws.map((w) => Math.max(w.saved, w.forecast))) * 1.1, bw = Wd / 5, y = (v) => H - 16 - (H - 18) * v / mx;
    return new Raw(`<svg class="spark" viewBox="0 0 ${Wd} ${H}" width="${Wd}" height="${H}" role="img" aria-label="Hours saved each week">${ws.map((w, i) => `<rect x="${i * bw + 2}" y="${y(w.saved)}" width="${bw - 8}" height="${H - 16 - y(w.saved)}" fill="#46536d"><title>${esc(day(w.week))}: ${w.saved} h saved, ${w.items} items, ${w.exceptions} to a person</title></rect><text x="${i * bw + bw / 2 - 2}" y="${H - 2}" text-anchor="middle" style="font:12px var(--sans);fill:#5c6780">${esc(day(w.week))}</text>`).join("")}<path d="M0 ${y(ws[0].forecast)}H${Math.max(ws.length, 2) * bw}" stroke="#1c4fc4" stroke-width="2" stroke-dasharray="4 3"/></svg>`);
  }
  function delivery() {
    const B = V.benefits, rp = V.replans[V.replans.length - 1], got = B.reduce((t, b) => t + (b.measured_month || 0), 0), said = B.reduce((t, b) => t + b.forecast_month, 0), wrong = V.flags.filter((f) => f.kind === "volume");
    const applied = wrong.every((f) => S.edits[f.step] && S.edits[f.step].volume && S.edits[f.step].volume.by === "measured");
    const plan = (R, moved) => R.sprints.map((sp, k) => h`<h3>${DAYS[k]}</h3><ol>${sp.map((id) => h`<li class="${moved.includes(id) ? "mv" : ""}">${step(id).name}${moved.includes(id) && " (moved)"}</li>`)}</ol>`);
    paint($("#view"), h`<div class="page stack"><div class="bar" style="margin:0"><h1>Delivery</h1><span class="mute">To ${V.now}</span></div>
      <section class="panel"><h2>${Math.round(got)} hours a month measured, ${Math.round(said)} forecast</h2><div class="tw"><table><thead><tr><th>Live</th><th>Hours saved each week <span style="color:var(--act)">- - forecast</span></th><th class="r">Measured</th><th class="r">Forecast</th><th class="r">Of forecast</th><th>Note</th></tr></thead><tbody>${B.map((b) => { const w = b.weeks[b.weeks.length - 1], r = b.measured_month / b.forecast_month; return h`<tr><td style="min-width:190px"><button class="link" data-step="${b.step}" data-f="l${b.step}">${b.name}</button><div class="src">since ${b.shipped_at.split(" ").slice(1, 3).join(" ")}, ${b.external_id}</div></td><td>${spark(b.weeks)}</td><td class="r nw">${num(b.measured_month)} h</td><td class="r nw">${num(b.forecast_month)} h</td><td class="r ${r < 0.85 ? "bad" : "good"}">${Math.round(r * 100)}%</td><td style="min-width:180px">${w.exception_rate > 0.2 ? `${Math.round(w.exception_rate * 100)}% go to a person: ${w.note}` : r > 1.5 ? `Handles about ${Math.round(w.items * 52 / 12)} a month, not ${V.deviations.find((d) => d.step === b.step).report}` : ""}</td></tr>`; })}</tbody></table></div></section>
      <section class="panel"><div class="bar"><h2>Volumes in the client\u2019s systems</h2>${!client() && h`<div class="end">${applied ? h`<a href="#plan">Plan uses the measured volumes</a>` : h`<button class="btn primary" data-a="measured">Plan with the measured volumes</button>`}</div>`}</div><div class="tw"><table><thead><tr><th>Step</th><th class="r">Report</th><th>Given by</th><th class="r">Measured</th><th>Counted in</th><th class="r">Difference</th></tr></thead><tbody>${V.deviations.map((d) => { const w = d.weeks.slice(-2), avg = Math.round(w.reduce((t, x) => t + x.monthly, 0) / w.length), off = avg / d.report - 1, big = Math.abs(off) > V.settings.tolerance; return h`<tr><td><button class="link" data-step="${d.step}" data-f="e${d.step}">${step(d.step).name}</button></td><td class="r">${d.report}</td><td>${d.source}</td><td class="r">${avg}</td><td>${d.where}</td><td class="r ${big ? "bad" : ""}">${Math.round(off * 100) === 0 ? "" : off > 0 ? "+" : "\u2212"}${Math.abs(Math.round(off * 100))}%</td></tr>`; })}</tbody></table></div></section>
      ${rp && h`<section class="panel"><h2>Re-plan ${rp._status}</h2><p class="mute">${rp.because.map((b) => `${step(b.step).name}: ${b.volume} a month`).join("; ")}</p><div class="rp"><div><h2 style="margin-top:12px">Report 1</h2>${plan(rp.from, [])}</div><div><h2 style="margin-top:12px">Report 2</h2>${plan(rp.to, rp.moves.map((m) => m.step))}</div></div>
        <table style="margin-top:16px"><tbody>${V.audit.filter((e) => e.target === rp.id || e.action === "report.issued").slice().reverse().map((e) => h`<tr><td class="nw mute" style="width:130px">${e.at}</td><td>${{ "replan.proposed": "Proposed from the measured volumes", "replan.sent": "Sent by " + person(e.actor), "replan.approved": "Approved by " + person(e.actor), "report.issued": "Report 2 emailed" }[e.action] || e.action}</td></tr>`)}</tbody></table></section>`}</div>`);
  }

  /* ---------------------------------------------------------------- sources */
  function sources() {
    const id = D.sources[U.sub] ? U.sub : "SOP-1", cites = {};
    A.steps.forEach((s) => { if (!s.excluded) new Set([s.source, s.volume_source, s.minutes_source].filter(Boolean).map((r) => r.source + ":" + r.line)).forEach((k) => (cites[k] = cites[k] || []).push(s.id)); });
    const title = (k) => D.sources[k].title.replace(/^(SOP|Interview|Sheet): /, "");
    paint($("#view"), h`<div class="page"><h1 class="vh">Sources</h1><div class="split"><nav class="sub" aria-label="Sources">${Object.keys(D.sources).map((k) => h`<a href="#sources/${k}" ${k === id && new Raw('aria-current="page"')}>${title(k)}<small>${k}, ${D.sources[k].kind.replace("Interview", "interview").replace("Sheet", "sheet")}</small></a>`)}<a href="#sources/systems" ${U.sub === "systems" && new Raw('aria-current="page"')}>Systems<small>${plural(Object.keys(D.tools).length, "tool")}</small></a></nav>
      ${U.sub === "systems" ? h`<section class="panel"><h2>Systems</h2><table><thead><tr><th>System</th><th>Used for</th><th>API</th><th>Steps</th></tr></thead><tbody>${Object.keys(D.tools).map((t) => h`<tr><td>${t}</td><td>${D.tools[t].what}</td><td class="${D.tools[t].api ? "" : "bad"}">${D.tools[t].api ? "Yes" : "No"}</td><td>${A.steps.filter((s) => !s.excluded && s.systems.includes(t)).map((s, i) => h`${i > 0 && ", "}<button class="link" data-step="${s.id}" data-f="y${t}${s.id}">${s.id}</button>`)}</td></tr>`)}</tbody></table></section>`
      : h`<section class="panel"><h2>${title(id)}</h2><ol class="lines">${D.sources[id].lines.map((l, i) => { const c = cites[id + ":" + i]; return h`<li class="${c ? "on" : ""}"><span>${i + 1}</span><span>${l}</span><span class="refs">${c && c.map((x) => h`<button class="link" data-step="${x}" data-f="u${i}${x}" title="${step(x).name}">${x}</button>`)}</span></li>`; })}</ol></section>`}</div></div>`);
    if (U.sub === "systems") $$(".sub a").forEach((a) => { if (a.hash !== "#sources/systems") a.removeAttribute("aria-current"); });
  }

  /* ---------------------------------------------------------------- settings */
  const PANES = [["", "Assumptions"], ["checks", "Checks"], ["jobs", "Jobs"], ["access", "Access"], ["log", "Audit log"]];
  const GUARD = { blocked_steps_not_planned: "Blocked or duplicate steps never reach the plan", low_volume_left_alone: "Steps under the minimum hours are left alone", no_api_left_alone: "Simple steps on systems with no API are left alone", dependencies_respected: "A step never ships before the one it follows", sprint_capacity_respected: "No sprint goes over its build days", no_publish_with_open_estimates: "A report with open numbers can\u2019t be published", only_client_confirms: "Only the client confirms a number", override_needs_a_reason: "A changed recommendation needs a reason", publish_when_settled: "A settled report can be published", edit_withdraws_published_report: "An edit withdraws a published report" };
  const CAN = { "step.ship": "Mark a step live", "replan.send": "Propose and send a re-plan", "replan.approve": "Approve a re-plan", "measure.run": "Measure now", "errors.manage": "Retry or drop failed jobs", "settings.edit": "Change service settings", read: "See results", "worker.run": "Run due jobs", "ops.read": "See jobs, integrations and the audit log", "logs.read": "See logs" };
  function settings() {
    const st = S.settings, off = client() && new Raw("disabled"), num1 = (k, t, step) => h`<label>${t}<input type="number" min="0" step="${step || 1}" data-c="setting" data-k="${k}" data-f="x${k}" value="${st[k]}" ${off}></label>`;
    const pane = {
      "": () => h`<section class="panel stack"><div><h2 style="margin-bottom:12px">Costs and capacity</h2><div class="form">${num1("loaded_rate", "Staff cost, $ an hour")}${num1("day_rate", "Build cost, $ a day", 50)}${num1("sprint_days", "Build days in 30 days")}${num1("min_hours", "Leave steps under, hours a month")}</div></div>
        <div><h2 style="margin-bottom:12px">Fit score weights</h2><div class="form">${[["decision", "Decision"], ["inputs", "Input"], ["systems", "Systems"], ["volume", "Volume"]].map(([k, t]) => h`<label>${t}<input type="number" min="0" max="100" data-c="weight" data-k="${k}" data-f="w${k}" value="${st.weights[k]}" ${off}></label>`)}</div></div>
        <div class="tw"><h2>Solutions</h2><table><thead><tr><th>Solution</th><th class="r">Automates</th><th class="r">Build days</th><th class="r">Runs at</th></tr></thead><tbody>${["workflow", "agent", "assist"].map((k) => { const P = D.picks[k]; return h`<tr><td><span style="display:flex;gap:8px">${ball(k)}${P.label}</span></td><td class="r nw">${Math.round(P.share * 100)}% <span class="mute">(${Math.round(P.share_range[0] * 100)} to ${Math.round(P.share_range[1] * 100)})</span></td><td class="r nw">${P.base_days}, +1 per extra system</td><td class="r nw">${P.run_year ? usd(P.run_year) + " a year" : "$" + P.run_per_item.toFixed(2) + " an item"}</td></tr>`; })}</tbody></table></div></section>`,
      checks: () => h`<section class="panel stack"><div><h2>Planted mistakes</h2><table class="checks"><tbody>${D.evals.planted.map((p) => h`<tr><td><button class="link" data-step="${p.step}" data-f="z${p.step}">${p.step}</button></td><td>${p.mistake}</td><td class="r ${p.caught ? "good" : "bad"}">${p.caught ? "Caught" : "Missed"}</td></tr>`)}<tr><td></td><td>Correct steps blocked by mistake</td><td class="r">${D.evals.false_alarms.join(", ") || "None"}</td></tr></tbody></table></div><div><h2>Rules</h2><table><tbody>${Object.keys(D.evals.guards).map((k) => h`<tr><td>${GUARD[k] || k}</td><td class="r ${D.evals.guards[k] ? "good" : "bad"}">${D.evals.guards[k] ? "Holds" : "Broken"}</td></tr>`)}</tbody></table></div></section>`,
      jobs: () => h`<section class="panel stack"><div><h2>Incidents</h2><table><tbody>${V.incidents.map((e) => h`<tr><td class="nw mute" style="width:130px">${e.at}</td><td>${e.action === "job.dead" ? h`<span class="bad">Failed four times.</span> <code>${e.detail.error}</code>` : e.action === "job.retry" ? "Retried by " + person(e.actor) : "Dropped by " + person(e.actor)}</td><td class="r nw"><code>${e.target}</code></td></tr>`)}</tbody></table></div>
        <div><h2>Jobs</h2><div class="tw"><table><thead><tr><th>Created</th><th>Kind</th><th>Key</th><th class="r">Tries</th><th>Status</th></tr></thead><tbody>${V.jobs.map((j) => h`<tr><td class="nw mute">${j.at}</td><td><code>${j.kind}</code></td><td><code>${j.key}</code></td><td class="r">${j.attempts}</td><td class="${j.status === "dead" ? "bad" : ""}">${j.status}</td></tr>`)}</tbody></table></div></div>
        <div><h2>Integrations</h2><div class="tw"><table><thead><tr><th>Name</th><th>Mode</th><th>Credentials</th><th class="r">Calls</th></tr></thead><tbody>${V.integrations.map((i) => h`<tr><td>${i.name}</td><td>${i.mode}</td><td><code>${i.env.join(", ")}</code></td><td class="r">${i.calls}</td></tr>`)}</tbody></table></div></div></section>`,
      access: () => h`<section class="panel tw"><h2>Access</h2><table><thead><tr><th>Action</th>${V.matrix.roles.map((r) => h`<th>${r}</th>`)}</tr></thead><tbody>${Object.keys(V.matrix.actions).map((a) => h`<tr><td>${CAN[a] || a}</td>${V.matrix.actions[a].map((v) => h`<td>${v ? "Yes" : h`<span class="mute">No</span>`}</td>`)}</tr>`)}</tbody></table></section>`,
      log: () => h`<section class="panel stack">${S.log.length > 0 && h`<div><h2>This session</h2><table><tbody>${S.log.slice().reverse().slice(0, 50).map((l) => h`<tr><td style="width:130px">${person(l.who)}</td><td>${l.what}</td></tr>`)}</tbody></table></div>`}<div><h2>Service, chain ${V.verify.ok ? "intact" : "broken at " + V.verify.broken_at}</h2><div class="tw"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th><th>Hash</th></tr></thead><tbody>${V.audit.map((e) => { const d = e.detail || {}, t = d.why || d.external_id || d.error || (d.from !== undefined ? d.from + " to " + d.to : "") || (d.moves && d.moves.map((m) => m.step + " " + m.from + " to " + m.to).join(", ")) || d.replan || ""; return h`<tr><td class="nw mute">${e.at}</td><td class="nw">${person(e.actor)}</td><td class="${e.action === "refused" ? "bad" : ""}"><code>${e.action}</code></td><td><code>${e.target}</code></td><td>${t}</td><td><code>${e.hash.slice(0, 8)}</code></td></tr>`; })}</tbody></table></div></div></section>`,
    };
    const sub = pane[U.sub] ? U.sub : "";
    paint($("#view"), h`<div class="page"><h1 class="vh">Settings</h1><div class="split"><nav class="sub" aria-label="Settings">${PANES.map(([v, t]) => h`<a href="#settings${v && "/" + v}" ${v === sub && new Raw('aria-current="page"')}>${t}</a>`)}</nav>${pane[sub]()}</div></div>`);
  }

  /* ---------------------------------------------------------------- routes. Older links keep working */
  const OLD = { matrix: "plan/steps", roadmap: "plan", evals: "settings/checks", admin: "settings/jobs" };
  function route() {
    let path = location.hash.slice(1).split("?")[0] || "map";
    if (OLD[path] || location.hash.includes("?")) { path = OLD[path] || path; history.replaceState(null, "", "#" + path); }
    const [v, sub] = path.split("/");
    if (v === "step") { U.view = "map"; U.sub = ""; U.step = step(sub) ? sub : null; } else {
      const next = VIEWS.some((x) => x[0] === v) ? v : "map";
      if (U.view !== next || U.sub !== (sub || "")) U.step = null;
      U.view = next; U.sub = sub || "";
    }
  }
  const TITLE = Object.fromEntries(VIEWS);
  function render() {
    header();
    ({ map, plan: planView, report, delivery, sources, settings })[U.view]();
    drawer();
    document.title = (U.view === "map" ? "" : TITLE[U.view] + ", ") + "Waypoint";
  }
  function select(id, from) {
    if (id && !U.step) opener = from;
    U.step = id;
    if (U.view === "map") {
      history.replaceState(null, "", id ? "#step/" + id : "#map"); render();
      if (!narrow.matches) { $("#side").scrollTop = 0; if (!id && opener) { const f = $$("[data-f]").find((x) => x.dataset.f === opener); if (f) f.focus({ preventScroll: true }); } }
    } else drawer();
  }

  /* ---------------------------------------------------------------- actions */
  const edit = (id, change) => { S.edits[id] = { ...(S.edits[id] || {}), ...change }; };
  const RANGE = { volume: [0, 100000], minutes: [0, 2400], loaded_rate: [1, 1000], day_rate: [1, 10000], sprint_days: [1, 90], min_hours: [0, 200] };
  const unit = { volume: " a month", minutes: " minutes" };
  function setNumber(id, k, v) {
    commit(`${step(id).name}: ${num(v)}${unit[k]}`, () => { edit(id, { [k]: { value: v, by: S.user } }); if (client()) delete S.asked[id + ":" + k]; });
  }
  function confirmStep(id) {
    const s = step(id);
    commit(`${client() ? "Confirmed" : "Assumed"}: ${s.name}`, () => { edit(id, { volume: { value: s.volume, by: S.user }, minutes: { value: s.minutes, by: S.user } }); if (client()) ["volume", "minutes"].forEach((k) => delete S.asked[id + ":" + k]); });
  }
  const consultant = (f) => (d, el) => client() ? toast("Only " + person("alex") + " can do that") : f(d, el);
  const redraft = () => { store(); planView(); };
  const act = {
    undo: goBack,
    reset() { undo.push(JSON.stringify(S)); S = fresh(); recompute(); store(); select(null); render(); toast("Started over", true); },
    close: () => select(null),
    mode(d) { U.mode = d.v; if (d.v === "load") U.step = null; history.replaceState(null, "", U.step ? "#step/" + U.step : "#map"); render(); },
    stage(d) { U.stage = +d.v; render(); },
    go(d) { location.hash = d.v; },
    source: consultant((d) => commit(`${step(d.id).name}: linked to ${d.src}, line ${+d.line + 1}`, () => edit(d.id, { evidence: { source: d.src, line: +d.line } }))),
    number: consultant((d) => setNumber(d.id, d.k, +d.v)),
    confirm: (d) => confirmStep(d.id),
    assume: consultant((d) => confirmStep(d.id)),
    ask: consultant((d) => commit(`Asked ${person("rita")}: ${step(d.id).name}`, () => { S.asked[d.id + ":" + d.k] = true; }, { keeps: true })),
    rule: consultant((d) => commit(`${step(d.id).name}: back to the rule`, () => { delete S.edits[d.id].override; })),
    exclude: consultant((d) => { const on = !(S.edits[d.id] || {}).exclude; commit(`${on ? "Left out" : "Brought back"}: ${step(d.id).name}`, () => edit(d.id, { exclude: on })); }),
    limit(d) { S.sc[d.k] = d.k === "horizon" ? +d.v : d.v; redraft(); },
    bump(d) { const max = d.k === "team_limit" ? 9 : 90; S.sc[d.k] = Math.min(max, Math.max(1, full(S.sc)[d.k] + +d.v)); redraft(); },
    clear() { S.sc = {}; redraft(); },
    unpin() { delete S.sc.pins; redraft(); },
    budget(d) { if (+d.v >= maxBudget()) delete S.sc.budget; else S.sc.budget = +d.v; redraft(); },
    save() { const used = S.saved.map((x) => x.name), name = ["Plan A", "Plan B", "Plan C"].find((n) => !used.includes(n)); S.saved.push({ name, sc: JSON.parse(JSON.stringify(S.sc)) }); redraft(); },
    open(d) { S.sc = JSON.parse(JSON.stringify(S.saved[+d.v].sc)); redraft(); },
    unsave(d) { S.saved.splice(+d.v, 1); redraft(); },
    adopt: consultant(() => commit("Plan in use changed", () => { S.adopted = JSON.parse(JSON.stringify(full(S.sc))); })),
    measured: consultant(() => { const F = V.flags.filter((f) => f.kind === "volume"); commit("Measured volumes used for " + F.map((f) => step(f.step).name).join(" and "), () => F.forEach((f) => edit(f.step, { volume: { value: f.measured, by: "measured" } }))); location.hash = "#plan"; }),
    sort(d) { U.sort = [d.v, U.sort[0] === d.v ? -U.sort[1] : ["name", "lane", "risk", "sprint", "payback"].includes(d.v) ? 1 : -1]; render(); },
    csv, print: () => window.print(),
    publish: consultant(() => { if (!W.blockers(A.steps).length) commit("Published to " + person("rita"), () => { S.published = { by: S.user }; }, { keeps: true }); }),
  };
  const bad = (el, text) => { el.setAttribute("aria-invalid", "true"); toast(text); };
  const changed = {
    user(el) { S.user = el.value; store(); render(); },
    pin(el) { const v = el.value, p = { ...(S.sc.pins || {}) }; if (v === "") delete p[el.dataset.id]; else p[el.dataset.id] = /^\d$/.test(v) ? +v : v; S.sc.pins = p; redraft(); },
    number(el, v) { const k = el.dataset.k; if (!(v > RANGE[k][0] && v <= RANGE[k][1])) return bad(el, `Use a number from 1 to ${RANGE[k][1]}`); setNumber(el.dataset.id, k, v); },
    lo: (el, v) => setRange(el, v, 0), hi: (el, v) => setRange(el, v, 1),
    setting(el, v) { const k = el.dataset.k; if (client()) return; if (!(v >= RANGE[k][0] && v <= RANGE[k][1])) return bad(el, `Use a number from ${RANGE[k][0]} to ${RANGE[k][1]}`); commit(`${el.parentNode.firstChild.textContent}: ${num(v)}`, () => { S.settings[k] = v; }); },
    weight(el, v) { if (client()) return; if (!(v >= 0 && v <= 100)) return bad(el, "Use a number from 0 to 100"); commit(`Weight of ${el.dataset.k}: ${num(v)}`, () => { S.settings.weights[el.dataset.k] = v; }); },
    staff(el, v) { if (client()) return; if (!(v >= 1 && v <= 5000)) return bad(el, "Use 1 to 5,000 hours"); commit(`${el.dataset.k}: ${num(v)} hours a month`, () => { S.settings.staff[el.dataset.k] = v; }); },
  };
  function setRange(el, v, i) {
    const { id, k } = el.dataset, s = step(id), r = E.span(s, k), next = [r[0], r[2]];
    next[i] = v;
    if (!(next[0] > 0 && next[0] <= s[k] && s[k] <= next[1] && next[1] <= RANGE[k][1])) return bad(el, `The range has to include ${num(s[k])}`);
    commit(`${s.name}: ${num(next[0])} to ${num(next[1])}${unit[k]}`, () => edit(id, { range: { ...((S.edits[id] || {}).range || {}), [k]: next } }));
  }

  document.addEventListener("click", (e) => {
    const demo = $(".demo[open]");
    if (demo && !demo.contains(e.target)) demo.open = false;
    const t = e.target.closest("[data-a],[data-step]");
    if (!t || t.disabled) return;
    if (t.dataset.a) return act[t.dataset.a](t.dataset, t);
    select(U.view === "map" && U.step === t.dataset.step ? null : t.dataset.step, t.dataset.f);
  });
  document.addEventListener("change", (e) => { const f = changed[e.target.dataset.c]; if (f) { e.target.removeAttribute("aria-invalid"); f(e.target, e.target.value === "" ? NaN : +e.target.value); } });
  document.addEventListener("input", (e) => { if (e.target.id === "bud") budgetTo(+e.target.value); });
  document.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target, id = f.dataset.id, text = f.why.value.trim().replace(/\s+/g, " ");
    if (client()) return;
    if (text.split(" ").length < 4) return bad(f.why, "Give a reason of at least four words");
    commit(`${step(id).name}: ${D.picks[f.pick.value].label}`, () => edit(id, { override: { pick: f.pick.value, why: text } }));
  });
  document.addEventListener("keydown", (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
    if ((e.key === "Enter" || e.key === " ") && e.target.getAttribute && e.target.getAttribute("role") === "button") { e.preventDefault(); return act[e.target.dataset.a](e.target.dataset); }
    if (e.key === "Escape") { const d = $(".demo[open]"); if (d) { d.open = false; return $("summary", d).focus(); } if (U.step) return select(null); }
    if (typing) return;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") { e.preventDefault(); return goBack(); }
    if (U.view === "map" && !e.metaKey && !e.ctrlKey && (e.key === "j" || e.key === "k")) {
      const ids = A.steps.map((s) => s.id), i = ids.indexOf(U.step);
      select(ids[Math.max(0, Math.min(ids.length - 1, i + (e.key === "j" ? 1 : -1)))], null);
    }
  });
  let dragging = null;
  document.addEventListener("dragstart", (e) => { const c = e.target.closest && e.target.closest("[data-drag]"); if (c) { dragging = c.dataset.drag; e.dataTransfer.setData("text/plain", dragging); e.dataTransfer.effectAllowed = "move"; } });
  const target = (e) => dragging && e.target.closest && e.target.closest("[data-drop]");
  document.addEventListener("dragover", (e) => { const c = target(e); $$(".col.drop").forEach((x) => x !== c && x.classList.remove("drop")); if (c) { e.preventDefault(); c.classList.add("drop"); } });
  document.addEventListener("drop", (e) => { const c = target(e); if (!c) return; e.preventDefault(); S.sc.pins = { ...(S.sc.pins || {}), [dragging]: c.dataset.drop === "out" ? "out" : +c.dataset.drop }; dragging = null; redraft(); });
  document.addEventListener("dragend", () => { dragging = null; $$(".col.drop").forEach((x) => x.classList.remove("drop")); });
  $("#skip").addEventListener("click", (e) => { e.preventDefault(); $("#view").focus(); });
  addEventListener("hashchange", () => { route(); render(); scrollTo(0, 0); });
  narrow.addEventListener("change", render);
  let seenWidth = 0;
  new ResizeObserver(() => {
    if (U.view === "map" && !narrow.matches) wires();
    if ($("#res") && seenWidth !== $("#res").clientWidth) { const first = !seenWidth; seenWidth = $("#res").clientWidth; if (!first) paint($("#res"), results()); }
  }).observe($("#view"));

  /* A link can open a state: ?as=rita, ?prep=settled (sources fixed, numbers confirmed), ?prep=published */
  recompute();
  if (params.get("prep")) {
    S.edits = { "S-03": { evidence: { source: "SOP-1", line: 4 } }, "S-07": { volume: { value: 60, by: "alex" } } };
    ["S-02", "S-04", "S-05", "S-11", "S-12"].forEach((id) => { const c = D.checked.find((x) => x.id === id); S.edits[id] = { volume: { value: c.volume, by: "rita" }, minutes: { value: c.minutes, by: "rita" } }; });
    if (params.get("prep") === "published") S.published = { by: "alex" };
    recompute();
  } else if (!params.size) restore();
  if (D.people[params.get("as")]) S.user = params.get("as");
  route(); render();
})();
