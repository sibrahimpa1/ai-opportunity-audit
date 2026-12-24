/* Waypoint, the page. All numbers come from scoring.js and engine.js, which match the Python code. */
(function () {
  "use strict";
  const D = window.WAYPOINT, W = WaypointScoring, E = WaypointEngine, B = WaypointBlueprint, V = D.service;
  W.init(D); E.init(D); B.init(D);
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
  const cap = (t) => t[0].toUpperCase() + t.slice(1);
  const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
  const SHORT = { workflow: "Automate", agent: "Agent, person reviews", assist: "AI drafts, person decides", leave: "Leave as is" };
  const DAYS = ["Days 1\u201330", "Days 31\u201360", "Days 61\u201390"];
  const STAGE = ["Today", "Day 30", "Day 60", "Day 90"];
  const ICON = { workflow: "zap", agent: "bot", assist: "pen-line", leave: "hand" };
  const ic = (n) => new Raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${WaypointIcons[n]}</svg>`);
  const tile = (pick, size, icon) => h`<span class="pk ${pick} ${size || ""}" role="img" aria-label="${icon ? "Done by people" : SHORT[pick]}">${ic(icon || ICON[pick])}</span>`;

  /* ---------------------------------------------------------------- state: what people decided (saved, undoable) and what is on screen */
  const KEY = "waypoint.3";
  const fresh = () => ({ user: "alex", edits: {}, settings: JSON.parse(JSON.stringify(D.settings)), adopted: null, published: null, asked: {}, saved: [], sc: {}, log: [] });
  let S = fresh(), A = null, memo = new Map(), undo = [];
  const U = { view: "overview", sub: "", step: null, filter: "all", mode: "decide", stage: 0, sort: ["value", -1] };
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  function store() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* private window: the page still works */ } }
  function restore() {
    try { load(localStorage.getItem(KEY)); } catch (e) { S = fresh(); recompute(); }
  }
  function load(text) {
    const got = JSON.parse(text);
    if (!got || !Object.keys(fresh()).every((k) => k in got) || !D.people[got.user]) return false;
    S = got; recompute(); inUse(); draft();
    return true;
  }
  function recompute() { memo.clear(); A = W.build(D.checked, S.edits, S.settings); }
  const once = (key, f) => { if (!memo.has(key)) memo.set(key, f()); return memo.get(key); };
  const step = (id) => A.steps.find((s) => s.id === id);
  const person = (u) => D.people[u] ? D.people[u].name.split(" ")[0] : V.users[u] ? V.users[u].name : "Service";
  const client = () => D.people[S.user].role === "client";

  const DECIDED = ["edits", "settings", "adopted", "published", "asked"];   // undo brings these back; limits, kept plans and the log stay
  function remember(what, keys) {
    undo.push({ who: S.user, what, was: JSON.stringify(Object.fromEntries(keys.map((k) => [k, S[k]]))) });
    if (undo.length > 50) undo.shift();
  }
  const mayUndo = () => undo.length > 0 && undo[undo.length - 1].who === S.user;
  function commit(what, change, opts) {
    remember(what, DECIDED);
    change();
    const o = opts || {}, withdrawn = S.published && !o.keeps;
    if (withdrawn) S.published = null;
    S.log.push({ who: S.user, what: what + (withdrawn ? "; the published report was withdrawn" : "") });
    recompute(); store(); render();
    toast(what + (withdrawn ? ". The published report was withdrawn" : ""), true);
  }
  function goBack() {
    if (!undo.length) return;
    if (!mayUndo()) return toast(`Only ${person(undo[undo.length - 1].who)} can undo that`);
    const u = undo.pop();
    S = { ...S, ...JSON.parse(u.was) };
    S.log.push({ who: S.user, what: "Undone: " + u.what });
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
  const useSc = () => full(S.adopted || {});   // never the limits someone is trying out on the plan page
  const fits = () => inUse().feasible !== false;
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
  const VIEWS = [["overview", "Overview", "layout-dashboard"], ["map", "Process", "workflow"], ["plan", "Plan", "calendar-range"], ["report", "Report", "file-text"], ["delivery", "Delivery", "activity"], ["sources", "Sources", "library"]];
  function header() {
    const open = $(".me[open]"), mine = queue().filter((q) => q.by === D.people[S.user].role).length, me = D.people[S.user];
    paint($("#top"), h`<a class="logo" href="#overview"><span class="mark">${ic("compass")}</span>Waypoint</a>
      <nav class="nav" aria-label="Main">${VIEWS.map(([v, t, i]) => h`<a href="#${v}" data-f="nav${v}" ${(U.view === v || (v === "plan" && U.view === "blueprint")) && new Raw('aria-current="page"')}>${ic(i)}${t}${v === "overview" && mine > 0 && h`<span class="count" title="${plural(mine, "step")} to settle">${mine}</span>`}</a>`)}</nav>
      <div class="tools"><button class="ib" data-a="undo" data-f="undo" aria-label="Undo" ${!mayUndo() && new Raw("hidden")}>${ic("undo-2")}</button><a class="ib" href="#settings" data-f="navset" aria-label="Settings" ${U.view === "settings" && new Raw('aria-current="page"')}>${ic("settings")}</a>
        <details class="me" ${open && new Raw("open")}><summary data-f="me" aria-label="${me.name}, ${me.role}. Change person"><span class="avatar">${initials(me.name)}</span><span>${person(S.user)}</span>${ic("chevron-down")}</summary><div class="menu">${Object.keys(D.people).map((u) => h`<button data-a="as" data-v="${u}" data-f="as${u}" aria-pressed="${String(S.user === u)}"><span class="avatar">${initials(D.people[u].name)}</span><span>${D.people[u].name}<small>${D.people[u].title}</small></span></button>`)}<hr><button data-a="reset">${ic("rotate-ccw")}Start over</button></div></details></div>`);
    paint($("#foot"), h`${D.client.name} is made up and the process map is sample output. <a href="https://github.com/sibrahimpa1/ai-opportunity-audit">Source code</a>`);
  }
  const initials = (n) => n.split(" ").map((w) => w[0]).join("").slice(0, 2);
  const chip = (icon, text) => h`<h2 class="chip"><span class="ico">${ic(icon)}</span>${text}</h2>`;
  const head = (title, sub, end) => h`<div class="head"><div class="grow"><h1>${title}</h1>${sub && h`<p>${sub}</p>`}</div>${end}</div>`;
  const seg = (label, opts, attr) => h`<div class="seg" role="group" aria-label="${label}">${opts.map(([v, t]) => h`<button ${new Raw(attr(v))}>${t}</button>`)}</div>`;
  const statusOf = (s) => {
    if (s.excluded) return ["", s.duplicate_of ? "Duplicate" : "Left out"];
    if (s.problems.some((p) => p.level === "block")) return ["bad", "Blocked"];
    if (s.problems.some((p) => p.level === "estimate")) return ["warn", "Unconfirmed"];
    return null;
  };

  /* ---------------------------------------------------------------- overview: impact against effort */
  function overview() {
    const use = inUse(), sc = useSc(), e = evaluated(use.sprints, sc), r = risk(use.sprints, sc), live = A.steps.filter((s) => !s.excluded), all = live.reduce((t, s) => t + s.score.hours, 0), st = stages(), months = e.value > e.run ? e.cost / (e.value - e.run) * 12 : null;
    const n = use.sprints.flat().length, top = st[0].roles.find((x) => x.role === st[0].bottleneck), after = top && st[3].roles.find((x) => x.role === top.role), q = queue();
    const kpi = (c, label, value, badge, cls) => h`<div class="card kpi"><div class="label"><span class="dot" style="--c:${c}"></span>${label}</div><div class="row"><div class="value">${value}</div>${badge && h`<span class="badge ${cls || ""}">${badge}</span>`}</div></div>`;
    paint($("#view"), h`${head(D.client.name, `${plural(live.length, "step")} mapped, ${num(all)} hours a month`)}
      <div class="grid g4">${kpi("var(--a1)", "Hours back a month", num(e.hours), all > 0 && Math.round(e.hours / all * 100) + "% of the work", "accent")}${kpi("var(--good)", "Worth a year", usd(e.value), plural(n, "step"), "good")}${kpi("var(--a2)", "Pays back in", months ? num(months) + " mo" : "never", usd(e.cost) + " to build")}${top && kpi("var(--bad)", "Busiest team", top.role, `${top.use}% to ${after.use}%`, after.use < top.use ? "good" : "bad")}</div>
      <div class="grid g-side"><div class="grid"><section class="card"><div class="card-head">${chip("target", "Impact and effort")}<div class="end">${seg("Show", [["all", "All"], ["plan", "In the plan"], ["open", "Not settled"]], (v) => `data-a="filter" data-v="${v}" data-f="fl${v}" aria-pressed="${String(U.filter === v)}"`)}</div></div>
          <div class="bubwrap" id="bub"></div><div class="legend" style="margin-top:10px">${["workflow", "agent", "assist"].map((k) => h`<span>${tile(k, "s")}${SHORT[k]}</span>`)}<span class="end">Bubble size: hours a month</span></div>
          ${tray(live)}</section>
        <section class="card"><div class="card-head">${chip("gauge", "Team workload")}<div class="end legend"><span><i class="dot" style="--c:#c3d4f8"></i>Today</span><span><i class="dot"></i>Day 90</span></div></div><div class="load">${st[0].roles.map((x) => { const y = st[3].roles.find((z) => z.role === x.role); return h`<div data-tip="${x.role}|${num(x.load)} of ${num(x.hours)} hours today|${num(y.load)} hours at day 90"><div class="t"><span>${x.role}</span><span class="muted">${x.use}% to ${y.use}%</span></div><div class="dual"><i class="${x.use >= 95 ? "hot" : ""}" style="width:${Math.min(100, x.use)}%"></i><i style="width:${Math.min(100, y.use)}%"></i></div></div>`; })}</div></section></div>
        <div class="grid"><section class="card hero"><span class="badge">Plan in use</span>${!fits() ? h`<p class="big" style="margin-top:16px;font-size:24px">It no longer fits its limits</p><p class="muted" style="margin:6px 0 18px">A number or cost changed after it was chosen</p><a class="btn" href="#plan">Choose a new plan ${ic("arrow-right")}</a></section>` : h`<p class="muted" style="margin-top:16px">Net return over ${sc.horizon} months</p><p class="big">${usd(e.net)}</p><p class="muted" style="margin:6px 0 18px">8 in 10 runs give ${k$(r.p10)} to ${k$(r.p90)}</p><a class="btn" href="#plan">Open the plan ${ic("arrow-right")}</a></section>`}
          <section class="card flush"><div class="card-head">${chip("list-checks", "To settle")}<span class="muted small">${q.length || ""}</span></div>${inbox(q)}</section>${q.length < 3 && n > 0 && h`<section class="card flush"><div class="card-head">${chip("calendar-range", DAYS[use.sprints.findIndex((x) => x.length)])}</div><ul class="list">${use.sprints.find((x) => x.length).map((id) => h`<li class="cellx">${tile(step(id).score.pick)}<span><button class="link" data-step="${id}" data-f="nx${id}">${step(id).name}</button><span class="sub">${plural(step(id).score.days, "build day")}, ${k$(step(id).score.value)} a year</span></span></li>`)}</ul></section>`}</div></div>`);
    drawBubbles();
  }
  function tray(live) {
    const leave = live.filter((s) => s.score.pick === "leave");
    return leave.length > 0 && h`<div class="tray"><span class="muted">Leave as is</span>${leave.map((s) => h`<button class="pill" data-step="${s.id}" data-f="lv${s.id}">${tile("leave", "s")}${s.name}</button>`)}</div>`;
  }
  const short = (t, n) => { if (t.length <= n) return t; const cut = t.slice(0, n), at = cut.lastIndexOf(" "); return (at > n / 2 ? cut.slice(0, at) : cut) + "\u2026"; };
  function drawBubbles() {
    const box = $("#bub");
    if (!box) return;
    const steps = A.steps.filter((s) => !s.excluded && s.score.pick !== "leave"), Wd = Math.max(280, box.clientWidth), small = Wd < 520, H = small ? 400 : 470, L = small ? 40 : 52, R = 10, T = 10, B = 46;
    if (!steps.length) return paint(box, h`<div class="empty"><span class="coin">${ic("target")}</span><h2>Nothing to build</h2><p>Every step is left as it is.</p></div>`);
    const days = steps.map((s) => s.score.days), x0 = Math.min(...days) - 1, x1 = Math.max(...days) + 1, top = Math.max(1, ...steps.map((s) => s.score.value)) * 1.25, big = Math.max(...steps.map((s) => s.score.hours), 1);
    const X = (d) => L + (Wd - L - R) * (d - x0) / (x1 - x0), Y = (v) => T + 28 + (H - T - 28 - B) * (1 - Math.sqrt(Math.max(0, v) / top)), rad = (s) => Math.max(small ? 13 : 15, Math.sqrt(s.score.hours / big) * (small ? 28 : 42));
    const P = steps.map((s) => ({ s, x: X(s.score.days), hx: X(s.score.days), y: Y(s.score.value), r: rad(s) })).sort((a, b) => b.r - a.r || (a.s.id < b.s.id ? -1 : 1));
    for (let n = 0; n < 160; n++) {   // bubbles that would overlap step aside, sideways only: the height stays true
      P.forEach((p) => { p.x += (p.hx - p.x) * 0.02; });
      P.forEach((a, i) => P.slice(i + 1).forEach((b) => {
        const dy = Math.abs(a.y - b.y), need = a.r + b.r + 3;
        if (dy >= need) return;
        const gap = Math.sqrt(need * need - dy * dy) - Math.abs(a.x - b.x);
        if (gap > 0) { const dir = a.x > b.x || (a.x === b.x && a.s.id > b.s.id) ? 1 : -1; a.x += dir * gap / 2; b.x -= dir * gap / 2; }
      }));
      P.forEach((p) => { p.x = Math.min(Wd - R - p.r, Math.max(L + p.r + 2, p.x)); p.y = Math.min(H - B - p.r - 2, Math.max(T + 30 + p.r, p.y)); });
    }
    const boxes = [], hit = (b) => P.some((p) => { const cx = Math.max(b.x, Math.min(p.x, b.x + b.w)), cy = Math.max(b.y, Math.min(p.y, b.y + b.h)); return (cx - p.x) ** 2 + (cy - p.y) ** 2 < (p.r + 2) ** 2; }) || boxes.some((o) => b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h);
    const label = {};
    if (!small) [...P].sort((a, b) => b.s.score.value - a.s.score.value).forEach((p) => {
      const at = (t) => { const w = t.length * 6.7 + 4; return [{ x: p.x + p.r + 6, y: p.y - 8, a: "start" }, { x: p.x - p.r - 6 - w, y: p.y - 8, a: "end" }, { x: p.x - w / 2, y: p.y - p.r - 20, a: "middle" }, { x: p.x - w / 2, y: p.y + p.r + 4, a: "middle" }].map((o) => ({ ...o, w, t, h: 16 })).find((b) => b.x > L && b.x + b.w < Wd - 2 && b.y > T + 28 && b.y + b.h < H - B - 22 && !hit(b)); };
      const spot = at(short(p.s.name, 44)) || at(short(p.s.name, 26));
      if (spot) { boxes.push(spot); label[p.s.id] = { t: spot.t, x: spot.a === "start" ? spot.x : spot.a === "end" ? spot.x + spot.w : spot.x + spot.w / 2, y: spot.y + 12, a: spot.a }; }
    });
    const marks = [500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1e6, 5e6, 2e7, 1e8].filter((v) => v <= top), ticks = [];
    marks.reverse().forEach((v) => { if (!ticks.length || Y(v) - Y(ticks[ticks.length - 1]) > 44) if (H - B - Y(v) > 26) ticks.push(v); });
    const each = Math.max(1, Math.ceil((x1 - x0) / 9)), xt = []; for (let d = Math.ceil(x0 + 1); d < x1; d += each) xt.push(d);
    const mx = (L + Wd - R) / 2, my = (T + H - B) / 2, shown = (s) => U.filter === "all" || (U.filter === "plan" ? sprintOf(s.id) !== null : !!statusOf(s));
    paint(box, new Raw(`<svg viewBox="0 0 ${Wd} ${H}" width="${Wd}" height="${H}" role="group" aria-label="Steps by build days and value a year">
      <defs><linearGradient id="q" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#2563eb" stop-opacity=".13"/><stop offset="1" stop-color="#06b6d4" stop-opacity=".05"/></linearGradient>${["workflow:#3b7bf6:#1d4fd0", "agent:#16b5d3:#0a7c99", "assist:#3c5fae:#172e66"].map((g) => { const [k, a, b] = g.split(":"); return `<linearGradient id="g-${k}" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`; }).join("")}</defs>
      <rect x="${L}" y="${T}" width="${Wd - L - R}" height="${H - T - B}" rx="16" fill="#f6f9fe"/><rect x="${L}" y="${T}" width="${mx - L}" height="${my - T}" rx="16" fill="url(#q)"/>
      ${ticks.map((v) => `<path d="M${L} ${Y(v)}H${Wd - R}" stroke="rgb(16 30 70/.07)"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${esc(k$(v))}</text>`).join("")}
      ${xt.map((d) => `<text x="${X(d)}" y="${H - B + 19}" text-anchor="middle">${d}</text>`).join("")}<text x="${(L + Wd - R) / 2}" y="${H - 6}" text-anchor="middle">Build days</text>
      <text class="quad" x="${L + 14}" y="${T + 23}">Quick wins</text><text class="quad" x="${Wd - R - 14}" y="${T + 23}" text-anchor="end">Big projects</text><text class="quad" x="${L + 14}" y="${H - B - 12}">Fill-ins</text><text class="quad" x="${Wd - R - 14}" y="${H - B - 12}" text-anchor="end">Later</text>
      ${P.map((p) => { const s = p.s, st = statusOf(s), k = sprintOf(s.id), z = Math.min(20, p.r * 0.9), l = label[s.id]; return `<g class="bub${shown(s) ? "" : " dim"}" tabindex="0" role="button" data-step="${esc(s.id)}" data-f="bu${esc(s.id)}" aria-pressed="${U.step === s.id}" aria-label="${esc(`${s.name}: ${usd(s.score.value)} a year, ${s.score.days} build days${st ? ", " + st[1].toLowerCase() : ""}`)}" data-tip="${esc(`${s.name}|${usd(s.score.value)} a year, ${plural(s.score.days, "build day")}|${num(s.score.hours)} hours a month now|${st ? st[1] : k === null ? "Not in the plan" : DAYS[k]}`)}"><circle class="ring" cx="${p.x}" cy="${p.y}" r="${p.r + 4}" fill="none" stroke="transparent" stroke-width="2.5"/><circle class="body" cx="${p.x}" cy="${p.y}" r="${p.r}" fill="url(#g-${s.score.pick})" stroke="#fff" stroke-width="1.5"/><svg x="${p.x - z / 2}" y="${p.y - z / 2}" width="${z}" height="${z}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${WaypointIcons[ICON[s.score.pick]]}</svg>${st ? `<circle cx="${p.x + p.r * 0.72}" cy="${p.y - p.r * 0.72}" r="7" fill="${st[0] === "bad" ? "#dc2648" : "#d97706"}" stroke="#fff" stroke-width="2"/>` : ""}${l ? `<text x="${l.x}" y="${l.y}" text-anchor="${l.a}">${esc(l.t)}</text>` : ""}</g>`; }).join("")}</svg>`));
  }

  /* ---------------------------------------------------------------- process map */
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
    const load = U.mode === "load", k = sprintOf(s.id), live = load && k !== null && k < U.stage, w = load && stages()[U.stage].steps[s.id], st = statusOf(s);
    const right = load ? live && h`<span class="badge good">${ic("check")}Live</span>` : st && h`<span class="badge ${st[0]}">${st[1]}</span>`;
    return h`<button class="node${s.excluded ? " off" : ""}" data-step="${s.id}" data-f="n${s.id}" aria-pressed="${String(U.step === s.id)}">${tile(load && !live ? "leave" : s.score.pick, "", load && !live ? "users" : null)}<span><b>${s.name}</b>
      <span class="m">${load && w ? h`<span class="${w.wait90 >= 3 ? "bad" : ""}">${w.wait90 >= 0.1 ? "waits up to " + num(w.wait90) + " days" : "no wait"}</span>` : s.duplicate_of ? "Same as " + step(s.duplicate_of).name : num(s.score.hours) + " h a month"}${right}</span></span></button>`;
  }
  function roleHead(ln) {
    if (U.mode !== "load") return h`${ln}`;
    const r = stages()[U.stage].roles.find((x) => x.role === ln);
    return r ? h`<span>${ln}</span><small class="${r.use >= 95 ? "bad" : ""}">${r.use}% busy</small><span class="meter"><i class="${r.use >= 95 ? "hot" : r.use >= 80 ? "near" : ""}" style="width:${Math.min(100, r.use)}%"></i></span>` : h`${ln}`;
  }
  const narrow = matchMedia("(max-width:860px)");
  function map() {
    const flows = D.workflows.map((wf) => {
      const L = layout(wf), hrs = L.steps.filter((s) => !s.excluded).reduce((t, s) => t + s.score.hours, 0);
      const body = narrow.matches
        ? wf.lanes.map((ln) => h`<div class="role solo">${roleHead(ln)}</div><ul class="steps">${L.steps.filter((s) => s.lane === ln).map((s) => h`<li>${node(s)}</li>`)}</ul>`)
        : h`<div class="lanes"><svg class="wires" aria-hidden="true"></svg>${wf.lanes.map((ln) => h`<div class="lane"><div class="role">${roleHead(ln)}</div><div class="track">${[0, 1, 2].map((c) => h`<div class="cell">${L.cell(ln, c).map(node)}</div>`)}</div></div>`)}</div>`;
      return h`<section class="card wf" data-wf="${wf.id}"><div class="card-head">${chip("workflow", wf.name)}<span class="badge end">${num(hrs)} h a month</span></div>${body}</section>`;
    });
    paint($("#view"), h`${head("Process", null, h`${U.mode === "load" && seg("After", STAGE.map((t, i) => [i, t]), (i) => `data-a="stage" data-v="${i}" data-f="s${i}" aria-pressed="${String(U.stage === i)}"`)}${seg("Show", [["decide", "Decisions"], ["load", "Workload"]], (m) => `data-a="mode" data-v="${m}" data-f="m${m}" aria-pressed="${String(U.mode === m)}"`)}`)}
      ${U.mode === "load" ? workload() : h`<div class="legend">${Object.keys(SHORT).map((k) => h`<span>${tile(k, "s")}${SHORT[k]}</span>`)}</div>`}${flows}`);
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
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(), x1 = ra.right - o.left, y1 = ra.top + ra.height / 2 - o.top, x2 = rb.left - o.left, y2 = rb.top + rb.height / 2 - o.top, m = x2 - 22;
        p += `<path d="M${x1} ${y1}H${m - 20}C${m} ${y1} ${m - 10} ${y2} ${x2 - 3} ${y2}"/><circle cx="${x2 - 3}" cy="${y2}" r="3.5" fill="#6b93ee" stroke="none"/>`;
      }));
      svg.setAttribute("width", o.width); svg.setAttribute("height", o.height);
      svg.innerHTML = `<g fill="none" stroke="#a9c1f3" stroke-width="2">${p}</g>`;
    });
  }
  function workload() {
    const all = stages(), now = all[U.stage], today = all[0];
    const flows = today.streams.map((x, i) => ({ name: step(x.steps[0]).name, was: x.lead90, is: now.streams[i].lead90 })).sort((a, b) => b.was - a.was), mx = Math.max(0.1, ...flows.map((f) => Math.max(f.was, f.is)));
    return h`<div class="grid g2"><section class="card"><div class="card-head">${chip("clock", "Hours for this work")}</div><div class="load">${now.roles.map((r, i) => h`<div style="display:grid;grid-template-columns:minmax(0,1fr) 78px;gap:16px;align-items:center"><div><div class="t"><span>${r.role}</span><span class="${r.use >= 95 ? "bad" : "muted"}">${U.stage > 0 ? today.roles[i].use + "% to " : ""}${r.use}%</span></div><span class="meter"><i class="${r.use >= 95 ? "hot" : r.use >= 80 ? "near" : ""}" style="width:${Math.min(100, r.use)}%"></i></span></div><input type="number" min="1" class="r" aria-label="Hours a month, ${r.role}" data-c="staff" data-k="${r.role}" data-f="h${r.role}" value="${r.hours}" ${client() && new Raw("disabled")}></div>`)}</div></section>
      <section class="card"><div class="card-head">${chip("hourglass", "9 in 10 done within")}</div><div class="load">${flows.map((f) => h`<div><div class="t"><span>${f.name}</span><span class="muted nw">${U.stage > 0 && num(f.was) + " to "}${num(f.is)} days</span></div><div class="dual"><i style="width:${f.was / mx * 100}%"></i><i style="width:${f.is / mx * 100}%"></i></div></div>`)}</div></section></div>`;
  }

  /* ---------------------------------------------------------------- what is open, and one step */
  function openBody(q, first) {
    const cls = first ? "btn sm primary" : "btn sm";
    const s = q.s, mine = q.by === D.people[S.user].role;
    if (q.kind === "evidence") {
      const e = s.evidence_suggest;
      return h`<p class="bad">The quoted source line doesn\u2019t exist</p>${mine && e && h`<p class="quote">${e.text}</p><div class="acts"><button class="${cls}" data-a="source" data-id="${s.id}" data-src="${e.source}" data-line="${e.line}">Use ${cite(e)}</button></div>`}`;
    }
    if (q.kind === "number") {
      const k = q.text.startsWith("The volume") ? "volume" : "minutes", g = s[k + "_suggest"], unit = k === "volume" ? " a month" : " minutes";
      return h`<p class="bad">${num(s[k])}${unit} isn\u2019t in the sources</p>${mine && g && h`<p class="quote">${D.sources[g.source].lines[g.line]}</p><div class="acts"><button class="${cls}" data-a="number" data-id="${s.id}" data-k="${k}" data-v="${g.value}">Use ${num(g.value)}</button></div>`}`;
    }
    const row = mine && h`<div class="two-in">${["volume", "minutes"].map((k) => h`<label>${k === "volume" ? "Items a month" : "Minutes each"}<input type="number" min="0" step="any" data-c="number" data-id="${s.id}" data-k="${k}" data-f="q${s.id}${k}" value="${s[k]}"></label>`)}</div>`;
    return h`${mine ? row : h`<p class="muted">${num(s.volume)} a month, ${num(s.minutes)} minutes each</p>`}${mine ? h`<div class="acts"><button class="${cls}" data-a="confirm" data-id="${s.id}" data-f="ok${s.id}">${ic("check")}Confirm</button></div>` : q.kind === "estimate" && !client() && h`<div class="acts"><button class="btn sm" data-a="assume" data-id="${s.id}">Use as my assumption</button></div>`}`;
  }
  function inbox(q) {
    const mine = q.filter((x) => x.by === D.people[S.user].role), rest = q.filter((x) => !mine.includes(x)), other = client() ? "alex" : "rita";
    if (!q.length) return h`<div class="empty" style="padding:36px 24px"><span class="coin">${ic("circle-check")}</span><h2>All settled</h2>${!client() || S.published ? h`<a class="btn${S.published ? "" : " primary"}" href="#report">${S.published ? "Open the report" : "Review the report"}</a>` : null}</div>`;
    return h`<ul class="list queue">${mine.map((x, i) => h`<li><div class="t"><button class="link" data-step="${x.s.id}" data-f="q${x.s.id}">${x.s.name}</button>${x.s.score.value > 0 && h`<span class="muted small nw">${k$(x.s.score.value)} a year</span>`}</div>${openBody(x, i === 0)}</li>`)}
      ${rest.map((x) => h`<li><div class="t"><button class="link" data-step="${x.s.id}" data-f="q${x.s.id}">${x.s.name}</button><span class="badge">With ${person(other)}</span></div></li>`)}</ul>`;
  }
  function numbers(s) {
    const sc = useSc(), rows = sens(inUse().sprints, sc);
    return ["volume", "minutes"].map((k) => {
      const r = E.span(s, k), row = rows.find((x) => x.kind === k && x.steps.includes(s.id)), asked = S.asked[s.id + ":" + k];
      const field = (part, v, t) => h`<label>${t}<input type="number" min="0" step="any" aria-label="${t}, ${k === "volume" ? "items a month" : "minutes each"}" data-c="${part}" data-id="${s.id}" data-k="${k}" data-f="${part}${s.id}${k}" value="${Math.round(v * 10) / 10}"></label>`;
      return h`<div class="well"><div class="cap"><span>${k === "volume" ? "Items a month" : "Minutes each"}</span>${asked ? h`<span class="badge accent">Asked ${person("rita")}</span>` : !client() && s.confirmed[k] !== "rita" && s.confirmed[k] && h`<button class="link a" data-a="ask" data-id="${s.id}" data-k="${k}">Ask ${person("rita")}</button>`}</div>
        <div class="row">${field("lo", r[0], "Low")}${field("number", r[1], "Expected")}${field("hi", r[2], "High")}</div><p class="small muted" style="margin-top:8px">${basis(s, k)}${row && row.breakeven > 0 && h`. Pays back above ${num(row.breakeven)}`}</p></div>`;
    });
  }
  function inspector(s) {
    const sc = s.score, k = sprintOf(s.id), q = queue().find((x) => x.s === s), edits = S.edits[s.id] || {}, w = S.settings.weights, apis = s.systems.map((t) => D.tools[t].api), st = statusOf(s);
    const fixed = s.problems.filter((p) => p.level === "fixed"), stat = (t, v) => h`<div class="well stat"><small>${t}</small><b>${v}</b></div>`;
    const parts = [["Decision", { rule: 1, extract: 0.7, judgement: 0 }[s.decision], w.decision, { rule: "by rule", extract: "reading", judgement: "judgement" }[s.decision]], ["Input", { structured: 1, semi: 0.6, unstructured: 0.4 }[s.inputs], w.inputs, { structured: "structured", semi: "partly structured", unstructured: "free text" }[s.inputs]],
      ["Systems", apis.every(Boolean) ? 1 : apis.some(Boolean) ? 0.5 : 0, w.systems, s.systems.map((t) => t + (D.tools[t].api ? "" : " (no API)")).join(", ")], ["Volume", s.volume >= 100 ? 1 : s.volume >= 50 ? 0.7 : s.volume >= 20 ? 0.4 : 0.1, w.volume, num(s.volume) + " a month"]];
    return h`<div class="ph">${tile(sc.pick, "l")}<div><span class="small muted">${s.id}, ${s.lane}</span><h1>${s.name}</h1></div><button class="ib x" data-a="close" data-f="close" aria-label="Close">${ic("x")}</button></div><div class="pb">
      ${q ? h`<section class="alert queue ${q.kind === "evidence" || q.kind === "number" ? "bad" : ""}">${openBody(q, true)}</section>` : st && s.duplicate_of && h`<section class="alert"><p>Same step as ${step(s.duplicate_of).name}, counted once</p></section>`}
      <section><div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px"><span class="badge accent">${D.picks[sc.pick].label}</span><span class="badge ${sc.risk === "high" ? "bad" : sc.risk === "medium" ? "warn" : "good"}">${cap(sc.risk)} risk</span>${sc.pick !== "leave" && !s.excluded && h`<span class="badge">${k === null ? "Not in the plan" : DAYS[k]}</span>`}</div><p>${sc.why}</p>
        ${sc.pick !== "leave" && h`<div class="grid g2 keep" style="margin-top:14px">${stat("Saves", `${num(sc.saved)} of ${num(sc.hours)} h a month`)}${stat("Worth", `${usd(sc.value)} a year`)}${stat("Build", `${sc.days} days, ${usd(sc.build)}`)}${stat("Pays back in", sc.payback ? num(sc.payback) + " months" : "never")}</div>`}</section>
      ${!B.problem(s) && h`<section><a class="btn sm" href="#blueprint/${s.id}">${ic("git-branch")}Open the blueprint</a></section>`}
      <section><h2>Numbers</h2><div class="nums">${numbers(s)}</div></section>
      ${s.source && h`<section><h2>Evidence</h2><p class="quote">${lineOf(s.source)}</p><p class="small" style="margin-top:6px"><a href="#sources/${s.source.source}">${cite(s.source)}</a></p></section>`}
      ${fixed.length > 0 && h`<section><h2>Corrected from the sources</h2><ul class="ticks">${fixed.map((p) => h`<li>${ic("circle-check")}<span>${p.text}</span></li>`)}</ul></section>`}
      <section><h2>Fit ${sc.fit} of 100</h2><div class="fit">${parts.map((p) => h`<div><div class="t"><b>${p[0]}</b><span class="muted">${p[3]}</span></div><span class="meter"><i style="width:${p[1] * 100}%"></i></span></div>`)}</div></section>
      ${!client() && h`<section><details class="more" ${s.override && new Raw("open")}><summary>Change the recommendation</summary><form data-s="override" data-id="${s.id}"><label class="vh" for="op">Recommendation</label><select id="op" name="pick">${Object.keys(D.picks).map((x) => h`<option value="${x}" ${x === sc.pick && new Raw("selected")}>${D.picks[x].label}</option>`)}</select>
        <label class="vh" for="ow">Reason, shown in the report</label><textarea id="ow" name="why" rows="2" maxlength="300" placeholder="Reason, shown in the report">${s.override ? s.override[1] : ""}</textarea><div class="acts" style="margin:0"><button class="btn sm primary">Save</button>${s.override && h`<button type="button" class="btn sm" data-a="rule" data-id="${s.id}">Back to the rule</button>`}</div></form></details></section>
      ${!s.duplicate_of && h`<section><button class="btn sm" data-a="exclude" data-id="${s.id}">${edits.exclude ? "Bring back" : "Leave out of the audit"}</button></section>`}`}</div>`;
  }
  let opener = null;
  function drawer() {
    const el = $("#drawer"), s = U.step && step(U.step), was = el.hidden;
    el.hidden = !s;
    if (s) { el.setAttribute("aria-label", s.name); if (el.dataset.id !== s.id) el.scrollTop = 0; el.dataset.id = s.id; paint(el, inspector(s)); if (was) $(".x", el).focus({ preventScroll: true }); return; }
    el.innerHTML = "";
    if (!was && opener) { const f = $$("[data-f]").find((x) => x.dataset.f === opener); if (f) f.focus({ preventScroll: true }); }
  }

  /* ---------------------------------------------------------------- plan */
  const planTabs = () => seg("Show", [["", "Roadmap"], ["steps", "All steps"], ["build", "Blueprints"]], (v) => `data-a="go" data-v="${v === "build" ? "#blueprint" : "#plan" + (v && "/" + v)}" data-f="t${v}" aria-pressed="${String(U.view === "blueprint" ? v === "build" : U.sub === v)}"`);
  const maxBudget = () => Math.ceil(E.candidates(A.steps).reduce((t, s) => t + s.score.build, 0) / 500) * 500;
  function limits() {
    const sc = full(S.sc), top = maxBudget(), b = sc.budget === null ? top : Math.min(top, sc.budget);
    const pickOne = (key, name, opts) => h`<div class="seg fill" role="group" aria-label="${name}">${opts.map(([v, t]) => h`<button data-a="limit" data-k="${key}" data-v="${v}" data-f="${key}${v}" aria-pressed="${String(String(sc[key]) === String(v))}">${t}</button>`)}</div>`;
    const stepper = (key, v, min, text) => h`<div class="stepper"><button class="btn" data-a="bump" data-k="${key}" data-v="-1" data-f="${key}-" aria-label="Fewer: ${text}" ${v <= min && new Raw("disabled")}>${ic("minus")}</button><input type="text" readonly tabindex="-1" aria-label="${text}" value="${v}"><button class="btn" data-a="bump" data-k="${key}" data-v="1" data-f="${key}+" aria-label="More: ${text}">${ic("plus")}</button></div>`;
    return h`<div><label class="lb" for="bud">Budget <output id="budout">${sc.budget === null ? "no limit" : usd(sc.budget)}</output></label><input type="range" id="bud" data-f="bud" min="0" max="${top}" step="500" value="${b}"></div>
      <div><div class="lb">Build days in 30 days</div>${stepper("sprint_days", sc.sprint_days, 1, "build days")}</div>
      <div><div class="lb">Changes per team in 30 days</div>${stepper("team_limit", sc.team_limit, 1, "changes per team")}</div>
      <div><div class="lb">Highest risk</div>${pickOne("max_risk", "Highest risk", [["low", "Low"], ["medium", "Medium"], ["high", "High"]])}</div>
      <div><div class="lb">Months counted</div>${pickOne("horizon", "Months counted", [[12, "12"], [24, "24"], [36, "36"]])}</div>
      <div><div class="lb">Numbers</div>${pickOne("stance", "Numbers", [["expected", "Expected"], ["cautious", "Cautious"]])}</div>
      <button class="btn sm" data-a="clear" ${!Object.keys(S.sc).length && new Raw("hidden")}>${ic("rotate-ccw")}Reset limits</button>`;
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
    return h`<div class="pcard" draggable="true" data-drag="${id}"><div class="h">${tile(s.score.pick, "s")}<button class="link" data-step="${id}" data-f="c${id}">${s.name}</button></div>${note && h`<div class="small muted">${note}</div>`}<div class="f"><span>${s.score.days} days, ${k$(s.score.value)} a year</span>${pinSelect(id)}</div></div>`;
  }
  const shape = (R) => JSON.stringify(R.sprints.map((x) => [...x].sort()));
  function planHead() { paint($("#planbar"), head("Plan", null, planTabs())); }
  function compare(P, sc) {
    const use = inUse(), same = shape(use) === shape(P);
    if (same && !S.saved.length) return null;
    const base = evaluated(use.sprints, sc).net;
    const line = (name, sprints, act, badge) => {
      const e = evaluated(sprints, sc), r = risk(sprints, sc);
      return h`<tr><td><b>${name}</b>${badge && h` <span class="badge accent">${badge}</span>`}</td><td class="r"><b>${usd(e.net)}</b>${e.net !== base && h`<span class="sub ${e.net > base ? "good" : "bad"}">${e.net > base ? "+" : ""}${usd(e.net - base)}</span>`}</td><td class="r nw">${k$(r.p10)} to ${k$(r.p90)}</td><td class="r">${r.positive}%</td><td class="r">${usd(e.cost)}</td><td class="r">${num(e.hours)}</td>${S.saved.length > 0 && h`<td class="r nw">${act}</td>`}</tr>`;
    };
    return h`<section class="card flush"><div class="card-head">${chip("layers", "Compare")}</div><div class="scroll"><table><thead><tr><th>Plan</th><th class="r">Net, ${sc.horizon} months</th><th class="r">8 in 10 runs</th><th class="r">Pays off</th><th class="r">Build cost</th><th class="r">Hours a month</th>${S.saved.length > 0 && h`<th><span class="vh">Actions</span></th>`}</tr></thead><tbody>${line("This plan", P.sprints, null, same && "In use")}${!same && line("Plan in use", use.sprints)}${S.saved.map((x, i) => line(x.name, E.solve(A.steps, S.settings, full(x.sc)).sprints, h`<button class="btn sm" data-a="open" data-v="${i}">Open</button> <button class="btn sm" data-a="unsave" data-v="${i}" aria-label="Remove ${x.name}">${ic("x")}</button>`))}</tbody></table></div></section>`;
  }
  const inner = (id) => { const el = $(id), c = el && getComputedStyle(el); return el ? Math.max(220, Math.floor(el.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight))) : 400; };
  function histogram(r, Wd) {
    if (!r.hist.length) return `<p class="muted">Nothing planned</p>`;
    const H = 190, L = 4, B = 26, w = (Wd - 2 * L) / 24, top = Math.max(...r.hist.map((b) => b.n)), lo = r.hist[0].from, st = (r.hist[23].from - lo) / 23 || 1, X = (v) => L + (v - lo) / st * w, y = (n) => H - B - (H - B - 30) * n / top;
    const mark = (v, a) => `<path d="M${X(v)} 22V${H - B}" stroke="#101628" stroke-opacity=".45" stroke-dasharray="3 3"/><text class="k" x="${X(v)}" y="14" text-anchor="${a}">${esc(k$(v))}</text>`;
    return `<svg viewBox="0 0 ${Wd} ${H}" width="${Wd}" role="img" aria-label="Returns from ${esc(usd(r.p10))} to ${esc(usd(r.p90))} in 8 of 10 runs, middle ${esc(usd(r.p50))}"><defs><linearGradient id="hb" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#2563eb"/><stop offset="1" stop-color="#06b6d4"/></linearGradient></defs>${r.hist.map((b, i) => { const mid = b.from + st / 2, on = mid >= r.p10 && mid <= r.p90, hh = H - B - y(b.n); return `<rect x="${L + i * w + 1.5}" y="${y(b.n)}" width="${Math.max(1, w - 3)}" height="${hh}" rx="${Math.min(4, hh / 2)}" fill="${on ? "url(#hb)" : "#cfdcf6"}" data-tip="${esc(`${usd(b.from)} to ${usd(b.from + st)}|${b.n} of ${D.engine.draws} runs`)}"/>`; }).join("")}
      ${lo < 0 && r.hist[23].from > 0 ? `<path d="M${X(0)} 26V${H - B}" stroke="#b91c3c" stroke-width="1.5"/><text x="${X(0)}" y="${H - 7}" text-anchor="middle">$0</text>` : `<text x="${L}" y="${H - 7}">${esc(k$(lo))}</text>`}<text x="${Wd - L}" y="${H - 7}" text-anchor="end">${esc(k$(lo + 24 * st))}</text>${mark(r.p10, "middle")}${mark(r.p50, "middle")}${mark(r.p90, "middle")}</svg>`;
  }
  function budgetCurve(P, Wd) {
    const F = P.frontier, H = 210, L = 46, B = 26, R = 12, mx = Math.max(1, F[F.length - 1].budget, P.cost), my = Math.max(1, ...F.map((p) => p.net), P.net), X = (v) => L + (Wd - L - R) * v / mx, Y = (v) => H - B - (H - B - 18) * Math.max(0, v) / my;
    const path = F.map((p, i) => (i ? "L" : "M") + `${X(p.budget)} ${Y(p.net)}`).join("");
    return `<svg viewBox="0 0 ${Wd} ${H}" width="${Wd}" role="group" aria-label="Net return at each budget"><defs><linearGradient id="bc" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#2563eb" stop-opacity=".3"/><stop offset="1" stop-color="#06b6d4" stop-opacity=".02"/></linearGradient></defs>${[0, 0.5, 1].map((f) => `<path d="M${L} ${Y(my * f)}H${Wd - R}" stroke="rgb(16 30 70/.09)"/><text x="${L - 8}" y="${Y(my * f) + 4}" text-anchor="end">${esc(k$(my * f))}</text>`).join("")}
      <path d="${path}L${X(F[F.length - 1].budget)} ${H - B}H${L}Z" fill="url(#bc)"/><path d="${path}" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>${F.slice(1).map((p, i) => `<circle class="pt" tabindex="0" role="button" data-a="budget" data-v="${p.budget}" data-f="b${i}" cx="${X(p.budget)}" cy="${Y(p.net)}" r="5" fill="#fff" stroke="#2563eb" stroke-width="2.5" aria-label="Budget ${esc(usd(p.budget))}: ${esc(usd(p.net))}" data-tip="${esc(`${usd(p.budget)} budget|${usd(p.net)} net, ${plural(p.steps, "step")}`)}"/>`).join("")}
      <circle cx="${X(P.cost)}" cy="${Y(P.net)}" r="11" fill="#06b6d4" fill-opacity=".25" pointer-events="none"/><circle cx="${X(P.cost)}" cy="${Y(P.net)}" r="6" fill="#0b7a9b" stroke="#fff" stroke-width="2" pointer-events="none"/>${[0, 0.5, 1].map((f) => `<text x="${X(mx * f)}" y="${H - 6}" text-anchor="${f === 1 ? "end" : "middle"}">${esc(k$(mx * f))}</text>`).join("")}</svg>`;
  }
  const RELAX = { budget: () => "$5,000 more budget", sprint_days: () => "2 more build days", team_limit: () => "1 more change per team", max_risk: (r) => r.by === "high" ? "High risk allowed" : "Medium risk allowed" };
  const BASIS = { quoted: "quoted", hedged: "quoted as \u201cabout\u201d", client: "confirmed", assumed: "assumed", estimate: "not confirmed", measured: "measured", range: "range set by hand" };
  function nameOf(r) {
    if (r.kind === "rate") return ["Hourly rate", `${usd(r.lo)} to ${usd(r.hi)}`];
    if (r.kind === "overrun") return ["Build time", "from faster than planned to well over"];
    if (r.kind === "share") return [D.picks[r.key.split(":")[1]].label, `automates ${Math.round(r.lo * 100)}% to ${Math.round(r.hi * 100)}%`];
    return [step(r.steps[0]).name + (r.steps.length > 1 ? " and " + (r.steps.length - 1) + " more" : ""), `${num(r.lo)} to ${num(r.hi)} ${r.kind === "volume" ? "a month" : "minutes"}, ${BASIS[r.basis]}`];
  }
  const askCell = (r) => { const id = r.steps[0], key = id + ":" + r.kind, c = step(id).confirmed[r.kind]; return S.asked[key] ? h`<span class="badge accent">Asked ${person("rita")}</span>` : client() || c === "rita" ? null : h`<button class="btn sm" data-a="ask" data-id="${id}" data-k="${r.kind}">Ask ${person("rita")}</button>`; };
  function drivers(P, sc) {
    const rows = sens(P.sprints, sc), seen = {}, flips = rows.filter((r) => r.flips && !seen[r.steps[0]] && (seen[r.steps[0]] = true)), top = rows.filter((r) => r.in_plan).slice(0, 8), mx = Math.max(1, ...top.map((r) => Math.max(r.mid - r.low, r.high - r.mid)));
    return h`${flips.length > 0 && h`<section class="card flush"><div class="card-head">${chip("scale", "Numbers that could change the plan")}</div><div class="scroll"><table><thead><tr><th>Number</th><th class="r">Now</th><th class="r">Worth building above</th><th class="r">Could be</th><th><span class="vh">Ask</span></th></tr></thead><tbody>${flips.map((r) => h`<tr><td><button class="link" data-step="${r.steps[0]}" data-f="k${r.key}">${nameOf(r)[0]}</button><span class="sub">${r.kind === "volume" ? "items a month" : "minutes each"}, ${BASIS[r.basis]}</span></td><td class="r">${num(r.value)}</td><td class="r"><b>${num(r.breakeven)}</b></td><td class="r nw">${num(r.lo)} to ${num(r.hi)}</td><td class="r">${askCell(r)}</td></tr>`)}</tbody></table></div></section>`}
      ${top.length > 0 && h`<section class="card"><div class="card-head">${chip("sliders-horizontal", "What the return depends on")}</div><div class="torn">${top.map((r) => {
        const [a, b] = nameOf(r), dn = r.low - r.mid, up = r.high - r.mid, ask = r.kind === "volume" || r.kind === "minutes";
        return h`<div class="row" data-tip="${a}|${b}"><div>${ask ? h`<button class="link" data-step="${r.steps[0]}" data-f="v${r.key}">${a}</button>` : h`<b>${a}</b>`}<span class="sub">${b}</span></div><div><div class="v"><span>${usd(dn)}</span><span>+${usd(up)}</span></div><div class="swing"><i class="neg" style="right:50%;width:${-dn / mx * 50}%"></i><i style="left:50%;width:${up / mx * 50}%"></i></div></div></div>`;
      })}</div></section>`}`;
  }
  function planHero(P, sc) {
    const r = risk(P.sprints, sc), same = shape(inUse()) === shape(P);
    return h`<section class="card hero"><div style="display:flex;gap:8px;flex-wrap:wrap">${same && h`<span class="badge">In use</span>`}<span class="badge">Pays off in ${r.positive}% of runs</span></div><p class="muted" style="margin-top:16px">Net return over ${sc.horizon} months</p><p class="big">${usd(P.net)}</p><p class="muted" style="margin:6px 0 18px">${usd(P.cost)} to build, ${num(P.hours)} hours back a month</p><div class="acts">${!client() && !same && h`<button class="btn" data-a="adopt" data-f="adopt">Use this plan</button>`}${same && h`<a class="btn" href="#report">Open the report ${ic("arrow-right")}</a>`}${S.saved.length < 3 && !same && h`<button class="btn ghost" data-a="save" data-f="save">Keep to compare</button>`}</div></section>`;
  }
  function results() {
    const sc = full(S.sc), P = draft();
    if (!P.feasible) return h`<div class="card empty"><span class="coin">${ic("scale")}</span><h2>No plan fits these limits</h2><p>The steps you fixed need more budget, more build days or another sprint.</p><button class="btn primary" data-a="unpin">Unfix the steps</button></div>`;
    const blocked = A.steps.filter((s) => !s.excluded && s.score.pick !== "leave" && s.problems.some((p) => p.level === "block"));
    return h`<div class="grid g2">${planHero(P, sc)}<section class="card" id="hist"><div class="card-head" style="margin-bottom:10px">${chip("trending-up", "Range of outcomes")}</div><div data-chart="hist"></div></section></div>
      ${compare(P, sc)}
      <div class="board">${P.sprints.map((sp, k) => h`<section class="col" data-drop="${k}"><header><h2>${DAYS[k]}</h2><span>${num(P.used[k])} of ${num(sc.sprint_days)} days</span></header><span class="meter"><i style="width:${100 * P.used[k] / sc.sprint_days}%"></i></span>${sp.length ? sp.map((id) => card(id)) : h`<p class="muted small">Nothing planned</p>`}</section>`)}
        ${blocked.length + P.left_out.length > 0 ? h`<section class="col out" data-drop="out"><header><h2>Left out</h2></header><div class="list2">${blocked.map((s) => h`<div class="pcard"><div class="h">${tile(s.score.pick, "s")}<button class="link" data-step="${s.id}" data-f="c${s.id}">${s.name}</button></div><div><span class="badge bad">Blocked by its source</span></div></div>`)}${P.left_out.map((r) => card(r.step, why(r)))}</div></section>` : h`<section class="col out" data-drop="out"><header><h2>Left out</h2><span>Nothing</span></header></section>`}</div>
      <section class="card" id="curve"><div class="card-head" style="margin-bottom:10px">${chip("wallet", "Return at each budget")}</div><div data-chart="curve"></div><div class="relax">${P.relax.filter((r) => r.adds > 0).map((r) => h`<span class="badge good">${RELAX[r.limit](r)}: +${usd(r.adds)}</span>`)}</div></section>
      ${drivers(P, sc)}`;
  }
  function drawPlan() {
    paint($("#res"), results());
    const P = draft();
    if (!P.feasible) return;
    $('[data-chart="hist"]').innerHTML = histogram(risk(P.sprints, full(S.sc)), inner("#hist"));
    $('[data-chart="curve"]').innerHTML = budgetCurve(P, inner("#curve"));
  }
  const COLS = [["name", "Step"], ["hours", "Hours", 1], ["saved", "Saved", 1], ["value", "Value a year", 1], ["build", "Build", 1], ["payback", "Payback", 1], ["fit", "Fit", 1], ["risk", "Risk"], ["sprint", "Planned"]];
  function field(s, k) { return k === "name" ? s[k] : k === "sprint" ? (sprintOf(s.id) === null ? 9 : sprintOf(s.id)) : k === "risk" ? { low: 0, medium: 1, high: 2 }[s.score.risk] : k === "payback" ? (s.score.payback === null ? 1e9 : s.score.payback) : s.score[k]; }
  function status(s) { const k = sprintOf(s.id); return s.score.pick === "leave" ? h`<span class="badge">Leave as is</span>` : s.problems.some((p) => p.level === "block") ? h`<span class="badge bad">Blocked</span>` : k === null ? h`<span class="badge">No</span>` : h`<span class="badge accent">${DAYS[k]}</span>`; }
  function stepsTable() {
    const [key, dir] = U.sort, rows = A.steps.filter((s) => !s.excluded).sort((a, b) => { const x = field(a, key), y = field(b, key); return (x < y ? -1 : x > y ? 1 : 0) * dir || (a.id < b.id ? -1 : 1); });
    return h`${head("Plan", null, planTabs())}<section class="card flush"><div class="card-head">${chip("list-checks", "Steps")}<div class="end"><button class="btn sm" data-a="csv">${ic("download")}Export CSV</button></div></div><div class="scroll"><table><thead><tr>${COLS.map(([k, t, r]) => h`<th class="${r ? "r" : ""}" ${key === k && new Raw(`aria-sort="${dir > 0 ? "ascending" : "descending"}"`)}><button data-a="sort" data-v="${k}" data-f="o${k}">${t}${key === k && (dir > 0 ? " \u2191" : " \u2193")}</button></th>`)}</tr></thead><tbody>${rows.map((s) => h`<tr><td style="min-width:290px"><span class="cellx">${tile(s.score.pick)}<span><button class="link" data-step="${s.id}" data-f="r${s.id}">${s.name}</button><span class="sub">${s.lane}</span></span></span></td><td class="r">${num(s.score.hours)}</td>${s.score.pick === "leave" ? h`<td></td><td></td><td></td>` : h`<td class="r">${num(s.score.saved)}</td><td class="r"><b>${usd(s.score.value)}</b></td><td class="r">${usd(s.score.build)}</td>`}<td class="r nw">${s.score.payback ? num(s.score.payback) + " mo" : s.score.pick === "leave" ? "" : "never"}</td><td class="r">${s.score.fit}</td><td><span class="badge ${s.score.risk === "high" ? "bad" : s.score.risk === "medium" ? "warn" : "good"}">${cap(s.score.risk)}</span></td><td>${status(s)}</td></tr>`)}</tbody></table></div></section>`;
  }
  function planView() {
    if (U.sub === "steps") return paint($("#view"), stepsTable());
    if (!$("#limits")) $("#view").innerHTML = val(h`<div id="planbar"></div><div class="plan"><details class="card limits" ${!narrow.matches && new Raw("open")}><summary>${chip("sliders-horizontal", "Limits")}${ic("chevron-down")}</summary><div id="limits"></div></details><div id="res"></div></div>`);
    planHead(); paint($("#limits"), limits()); drawPlan();
  }
  let wait;
  function budgetTo(v) {
    const top = maxBudget();
    if (v >= top) delete S.sc.budget; else S.sc.budget = v;
    $("#budout").textContent = v >= top ? "no limit" : usd(v);
    $("#res").classList.add("stale"); clearTimeout(wait);
    wait = setTimeout(() => { store(); if (!$("#res")) return; $("#res").classList.remove("stale"); drawPlan(); }, 60);
  }
  function csv() {
    const cell = (v) => { v = v === null || v === undefined ? "" : v; if (typeof v === "string" && /^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\r\n]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : v; };
    const rows = [["Step", "Name", "Team", "Recommendation", "Risk", "Hours a month", "Hours saved", "Value a year", "Build days", "Build cost", "Running cost a year", "Payback months", "Sprint", "Reason"]];
    A.steps.filter((s) => !s.excluded).forEach((s) => { const c = s.score, k = sprintOf(s.id); rows.push([s.id, s.name, s.lane, D.picks[c.pick].label, c.risk, c.hours, c.saved, c.value, c.days, c.build, c.run, c.payback, k !== null ? k + 1 : s.problems.some((p) => p.level === "block") ? "Blocked" : c.pick === "leave" ? "Leave" : "Not planned", c.why]); });
    save("opportunities.csv", "text/csv", "\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n");
  }
  function save(name, type, text) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------------------------------------------------------------- blueprint: what a builder starts from */
  const PART = { trigger: "play", read: "download", once: "layers", claude: "bot", check: "list-checks", review: "user-check", write: "send", log: "history" };
  function blueprintView() {
    const order = (s) => sprintOf(s.id) === null ? 9 : sprintOf(s.id), can = A.steps.filter((s) => !B.problem(s)).sort((a, b) => order(a) - order(b) || b.score.value - a.score.value), s = U.sub ? step(U.sub) : can[0], why = s && B.problem(s);
    const nav = subnav("Blueprints", can.map((x) => ["#blueprint/" + x.id, ICON[x.score.pick], x.name, sprintOf(x.id) === null ? "Not in the plan" : DAYS[sprintOf(x.id)], x === s]));
    if (!s || why) return paint($("#view"), h`${head("Plan", null, planTabs())}<div class="split">${can.length > 0 && nav}<section class="card empty"><span class="coin">${ic("git-branch")}</span><h2>${s ? s.name : U.sub ? "No such step" : "Nothing to build"}</h2><p>${why || "Pick a step that is planned."}</p>${why && !s.excluded && s.score.pick !== "leave" && h`<button class="btn primary" data-step="${s.id}" data-f="bs">Open the step</button>`}</section></div>`);
    const b = B.build(s, A.steps, S.settings), ok = b.stop !== null && b.volume >= b.stop, top = Math.max(b.volume, b.stop || 0) * 1.15;
    paint($("#view"), h`${head("Plan", null, planTabs())}<div class="split">${nav}<div class="stack" style="min-width:0">
      <section class="card bp-head">${tile(b.pick, "l")}<div class="grow"><h2>${b.name}</h2><span class="sub">${plural(b.days, "build day")}, ${D.picks[b.pick].label}</span></div><button class="btn primary" data-a="n8n" data-id="${b.step}">${ic("download")}Download for n8n</button></section>
      <div class="grid g-bp"><section class="card"><div class="card-head">${chip("git-branch", "Flow")}</div><ol class="flow">${b.flow.map((f) => h`<li class="${f.kind}"><span class="pt">${ic(PART[f.kind])}</span><div><b>${f.title}</b>${f.no && h`<span class="no">${ic("arrow-right")}<span>If not: ${f.no[0].toLowerCase() + f.no.slice(1)}</span></span>`}</div></li>`)}</ol></section>
      <div class="stack" style="align-content:start"><section class="card"><div class="card-head">${chip("shield-check", "Before it goes live")}</div><ul class="ticks">${b.checks.map((c) => h`<li>${ic("circle-check")}<span>${c}</span></li>`)}</ul></section>
        <section class="card"><div class="card-head">${chip("gauge", "Pays for itself")}<span class="badge ${ok ? "good" : "bad"} end">${ok ? "Yes" : "No"}</span></div>${b.stop === null ? h`<p>It costs more to run than it saves.</p>` : h`<p>From ${num(b.stop)} items a month, within ${b.months} months</p><div class="line" role="img" aria-label="${num(b.volume)} items a month now, ${num(b.stop)} needed"><i class="${ok ? "" : "hot"}" style="width:${b.volume / top * 100}%"></i><u style="left:${b.stop / top * 100}%"></u></div><p class="small muted">${num(b.volume)} a month now</p>`}</section>
        <section class="card"><div class="card-head">${chip("key-round", "Set up first")}</div><ul class="setup">${b.setup.map((x) => h`<li><b>${x.name}</b><span class="sub">${x.need}</span></li>`)}</ul></section></div></div>
      ${b.prompt && h`<section class="card"><div class="card-head">${chip("bot", "Instructions for Claude")}</div><p class="quote">${b.prompt}</p></section>`}</div></div>`);
    document.fonts.ready.then(() => {   // on a phone the list runs sideways: bring the open step into view
      const list = $(".subnav"), on = list && list.querySelector("[aria-current]");
      if (on && list.scrollWidth > list.clientWidth) list.scrollLeft += on.getBoundingClientRect().left - list.getBoundingClientRect().left - 18;
    });
  }
  function n8n(d) {
    const s = step(d.id), b = s && B.build(s, A.steps, S.settings);
    if (b) { save(`waypoint-${b.step}.json`, "application/json", JSON.stringify(b.workflow, null, 2)); toast("Import the file in n8n, then add your credentials"); }
  }

  /* ---------------------------------------------------------------- report */
  function report() {
    const open = queue().filter((q) => q.kind !== "asked"), use = inUse(), sc = useSc(), e = evaluated(use.sprints, sc), r = risk(use.sprints, sc), planned = use.sprints.flat().map(step);
    if (client() && !S.published) {
      const mine = open.filter((q) => q.by === "client").length;
      return paint($("#view"), h`<h1 class="vh">Report</h1><div class="card empty"><span class="coin">${ic("file-text")}</span><h2>No report yet</h2><p>${mine ? plural(mine, "step needs", "steps need") + " your numbers first" : person("alex") + " is still working on it"}</p>${mine > 0 && h`<a class="btn primary" href="#overview">Confirm the numbers</a>`}</div>`);
    }
    const live = A.steps.filter((s) => !s.excluded), top = [...planned].sort((a, b) => b.score.value - a.score.value).slice(0, 5), people = live.filter((s) => s.score.pick === "assist"), leave = live.filter((s) => s.score.pick === "leave"), mx = Math.max(1, ...top.map((s) => s.score.value));
    const later = live.filter((s) => s.score.pick !== "leave" && !planned.includes(s)), months = e.value > e.run ? e.cost / (e.value - e.run) * 12 : null;
    const reasons = (list) => h`<div class="stack" style="gap:12px">${list.map((s) => h`<div class="well cellx">${tile(s.score.pick)}<div><b>${s.name}</b><span class="sub">${s.score.why.replace(/^A person must decide: (\w)/, (m, c) => c.toUpperCase())}</span></div></div>`)}</div>`;
    paint($("#view"), h`<div class="noprint docw">${head(h`Report <span class="badge ${S.published ? "good" : ""}" style="vertical-align:middle;letter-spacing:0">${S.published ? "Published" : "Draft"}</span>`, null, h`${!fits() && h`<a class="btn" href="#plan">The plan no longer fits</a>`}${open.length > 0 && h`<a class="btn" href="#overview">${plural(open.length, "step")} to settle</a>`}<button class="btn" data-a="print">${ic("printer")}Print</button>${!client() && !S.published && h`<button class="btn primary" data-a="publish" ${(open.length > 0 || !fits()) && new Raw("disabled")}>${ic("send")}Publish to ${person("rita")}</button>`}`)}</div>
      <article class="card doc"><div class="cover"><span>${D.client.name}</span><h1>Where to automate first</h1><p>${D.people.alex.name} for ${D.people.rita.name}</p>
        <dl class="facts"><div><dt>Hours back a month</dt><dd>${num(e.hours)}</dd></div><div><dt>Worth a year</dt><dd>${usd(e.value)}</dd></div><div><dt>Build cost</dt><dd>${usd(e.cost)}</dd></div><div><dt>Pays back in</dt><dd>${months ? num(months) + " months" : "never"}</dd></div></dl></div>
      <div class="body"><section><p class="lead">${D.summary}</p><p class="lead" style="margin-top:12px">Over ${sc.horizon} months the plan should return ${usd(r.p50)} after its costs. In 8 of 10 simulated outcomes it returns between ${usd(r.p10)} and ${usd(r.p90)}.</p></section>
      <section><h2>Roadmap</h2><div class="road">${use.sprints.map((sp, k) => h`<div class="well"><b>${DAYS[k]}</b><ul>${sp.length ? sp.map((id) => h`<li>${tile(step(id).score.pick, "s")}${step(id).name}</li>`) : h`<li class="muted">Nothing planned</li>`}</ul></div>`)}</div>${later.length > 0 && h`<p class="small muted" style="margin-top:12px">Not planned: ${later.map((s) => s.name).join("; ")}</p>`}</section>
      ${top.length > 0 && h`<section><h2>Largest savings</h2><div class="load">${top.map((s) => h`<div><div class="t"><span class="cellx">${tile(s.score.pick, "s")}<button class="link" data-step="${s.id}" data-f="d${s.id}">${s.name}</button></span><span class="nw">${usd(s.score.value)} a year</span></div><span class="meter"><i style="width:${s.score.value / mx * 100}%"></i></span><span class="sub" style="margin-top:5px">${D.picks[s.score.pick].label}, ${num(s.score.saved)} hours a month${s.score.payback ? ", pays back in " + num(s.score.payback) + " months" : ""}${s.override ? ". " + s.override[1] : ""}</span></div>`)}</div></section>`}
      ${people.length > 0 && h`<section><h2>A person still decides</h2>${reasons(people)}</section>`}
      ${leave.length > 0 && h`<section><h2>Leave as is</h2>${reasons(leave)}</section>`}
      <section><h2>Where the numbers come from</h2><div class="scroll"><table><thead><tr><th>Step</th><th class="r">Items a month</th><th class="r">Minutes each</th></tr></thead><tbody>${live.map((s) => h`<tr><td><b>${s.name}</b></td>${["volume", "minutes"].map((k) => h`<td class="r">${num(s[k])}<span class="sub">${basis(s, k)}</span></td>`)}</tr>`)}</tbody></table></div></section></div></article>`);
  }

  /* ---------------------------------------------------------------- delivery */
  const day = (w) => { const d = new Date(w + "T00:00:00Z"); return d.getUTCDate() + " " + d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" }); };
  function spark(ws, i0) {
    const Wd = 340, H = 130, B = 22, mx = Math.max(0.1, ...ws.map((w) => Math.max(w.saved, w.forecast))) * 1.15, bw = Wd / Math.max(4, ws.length), y = (v) => H - B - (H - B - 6) * v / mx;
    return new Raw(`<svg viewBox="0 0 ${Wd} ${H}" width="100%" role="img" aria-label="Hours saved each week"><defs><linearGradient id="sp${i0}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#2563eb"/><stop offset="1" stop-color="#06b6d4"/></linearGradient></defs>${ws.map((w, i) => `<rect x="${i * bw + 8}" y="${y(w.saved)}" width="${bw - 16}" height="${Math.max(0, H - B - y(w.saved))}" rx="6" fill="url(#sp${i0})" data-tip="${esc(`Week of ${day(w.week)}|${w.saved} h saved, ${w.forecast} h forecast|${w.items} items, ${w.exceptions} to a person`)}"/><text x="${i * bw + bw / 2}" y="${H - 5}" text-anchor="middle">${esc(day(w.week))}</text>`).join("")}<path d="M4 ${y(ws[0].forecast)}H${Wd - 4}" stroke="#101628" stroke-opacity=".55" stroke-width="1.5" stroke-dasharray="5 4"/></svg>`);
  }
  function delivery() {
    const B = V.benefits, rp = V.replans[V.replans.length - 1], got = B.reduce((t, b) => t + (b.measured_month || 0), 0), said = B.reduce((t, b) => t + b.forecast_month, 0), wrong = V.flags.filter((f) => f.kind === "volume");
    const applied = wrong.every((f) => S.edits[f.step] && S.edits[f.step].volume && S.edits[f.step].volume.by === "measured");
    const plan = (R, moved) => R.sprints.map((sp, k) => h`<h3>${DAYS[k]}</h3><ul>${sp.map((id) => h`<li>${tile(step(id).score.pick, "s")}<span>${step(id).name}</span>${moved.includes(id) && h`<span class="badge accent">Moved</span>`}</li>`)}</ul>`);
    const dev = V.deviations.map((d) => { const w = d.weeks.slice(-2), avg = Math.round(w.reduce((t, x) => t + x.monthly, 0) / w.length), off = avg / d.report - 1; return { d, avg, off, big: Math.abs(off) > V.settings.tolerance }; }), top = Math.max(...dev.map((x) => Math.max(x.avg, x.d.report))) * 1.05;
    paint($("#view"), h`${head("Delivery", "Measured to " + V.now)}
      <div class="grid g-side"><section class="card hero"><span class="badge">${plural(B.length, "step")} live</span><p class="muted" style="margin-top:16px">Hours saved a month</p><p class="big">${num(got)}<span> of ${num(said)} forecast</span></p><span class="meter" style="background:rgb(255 255 255/.22);margin:16px 0 0"><i style="width:${Math.min(100, got / said * 100)}%;background:#fff"></i></span></section>
        <section class="card" style="display:grid;gap:10px;align-content:center;height:100%">${chip("flag", "Measured volumes")}<p>${plural(wrong.length, "number")} in the report ${wrong.length === 1 ? "was" : "were"} wrong</p>${!client() && h`<div>${applied ? h`<a class="btn" href="#plan">${ic("check")}Used in the plan</a>` : h`<button class="btn primary" data-a="measured">Plan with measured volumes</button>`}</div>`}</section></div>
      <div class="grid g3">${B.map((b, i) => { const w = b.weeks[b.weeks.length - 1], r = b.measured_month / b.forecast_month; return h`<section class="card dcard"><div class="cellx">${tile(b.pick)}<div style="flex:1;min-width:0"><button class="link" data-step="${b.step}" data-f="l${b.step}">${b.name}</button><span class="sub">Live since ${b.shipped_at.split(" ").slice(1, 3).join(" ")}</span></div></div><div class="kpi"><div class="row"><div class="value">${num(b.measured_month)} h</div><span class="badge ${r < 0.85 ? "bad" : r > 1.5 ? "warn" : "good"}">${Math.round(r * 100)}% of forecast</span></div></div>${spark(b.weeks, i)}<p class="small muted">${w.exception_rate > 0.2 ? `${Math.round(w.exception_rate * 100)}% go to a person: ${w.note}` : r > 1.5 ? `Handles about ${Math.round(w.items * 52 / 12)} a month, not ${V.deviations.find((d) => d.step === b.step).report}` : "Dashed line: forecast"}</p></section>`; })}</div>
      <section class="card flush"><div class="card-head">${chip("database", "Volumes in the client\u2019s systems")}<div class="end legend"><span><i class="dot" style="--c:#7f8ca6"></i>Report</span><span><i class="dot"></i>Measured</span></div></div><div class="list">${dev.map(({ d, avg, off, big }) => h`<div class="cmpbar"><div><button class="link" data-step="${d.step}" data-f="e${d.step}">${step(d.step).name}</button><span class="sub">${d.report}, ${d.source}</span></div><div class="dumb" data-tip="${step(d.step).name}|Report: ${d.report} a month|${d.where}: ${avg} a month"><u></u><i class="${big ? "hot" : ""}" style="left:${Math.min(avg, d.report) / top * 100}%;width:${Math.abs(avg - d.report) / top * 100}%"></i><b style="left:${d.report / top * 100}%"></b><b class="now ${big ? "hot" : ""}" style="left:${avg / top * 100}%"></b></div><span class="badge ${big ? "bad" : "good"}">${avg} a month, ${Math.round(off * 100) === 0 ? "" : off > 0 ? "+" : "\u2212"}${Math.abs(Math.round(off * 100))}%</span></div>`)}</div></section>
      ${rp && h`<section class="card"><div class="card-head">${chip("git-branch", "Re-plan")}<span class="badge good">${cap(rp._status)}</span></div><div class="grid g-side"><div class="rp"><div class="well"><b>Report 1</b>${plan(rp.from, [])}</div><div class="well"><b>Report 2</b>${plan(rp.to, rp.moves.map((m) => m.step))}</div></div>
        <ul class="tl">${V.audit.filter((e) => e.target === rp.id || e.action === "report.issued").slice().reverse().map((e) => h`<li><b>${{ "replan.proposed": "Proposed from the measured volumes", "replan.sent": "Sent by " + person(e.actor), "replan.approved": "Approved by " + person(e.actor), "report.issued": "Report 2 emailed" }[e.action] || e.action}</b><span class="sub">${e.at}</span></li>`)}</ul></div></section>`}`);
  }

  /* ---------------------------------------------------------------- sources */
  const subnav = (label, items) => h`<nav class="card subnav" aria-label="${label}">${items.map(([href, icon, t, sub, on]) => h`<a href="${href}" data-f="${href}" ${on && new Raw('aria-current="page"')}><span class="ico">${ic(icon)}</span><span>${t}${sub && h`<small>${sub}</small>`}</span></a>`)}</nav>`;
  function sources() {
    const sys = U.sub === "systems", id = Object.prototype.hasOwnProperty.call(D.sources, U.sub) ? U.sub : "SOP-1", cites = {}, kind = { SOP: "file-text", Interview: "quote", Sheet: "clock" };
    A.steps.forEach((s) => { if (!s.excluded) new Set([s.source, s.volume_source, s.minutes_source].filter(Boolean).map((r) => r.source + ":" + r.line)).forEach((k) => (cites[k] = cites[k] || []).push(s.id)); });
    const title = (k) => D.sources[k].title.replace(/^(SOP|Interview|Sheet): /, ""), refs = (ids, f) => ids.map((x) => h`<button class="badge accent" data-step="${x}" data-f="${f}${x}" data-tip="${step(x).name}">${x}</button>`);
    paint($("#view"), h`${head("Sources")}<div class="split">${subnav("Sources", Object.keys(D.sources).map((k) => ["#sources/" + k, kind[D.sources[k].kind], title(k), `${k}, ${plural(D.sources[k].lines.length, "line")}`, !sys && k === id]).concat([["#sources/systems", "plug", "Systems", plural(Object.keys(D.tools).length, "tool"), sys]]))}
      ${sys ? h`<section class="card flush"><div class="card-head">${chip("plug", "Systems")}</div><div class="scroll"><table><thead><tr><th>System</th><th>API</th><th>Steps</th></tr></thead><tbody>${Object.keys(D.tools).map((t) => h`<tr><td><b>${t}</b><span class="sub">${D.tools[t].what}</span></td><td><span class="badge ${D.tools[t].api ? "good" : "bad"}">${D.tools[t].api ? "Yes" : "None"}</span></td><td><span class="refs" style="justify-content:flex-start">${refs(A.steps.filter((s) => !s.excluded && s.systems.includes(t)).map((s) => s.id), "y" + t)}</span></td></tr>`)}</tbody></table></div></section>`
      : h`<section class="card flush"><div class="card-head">${chip(kind[D.sources[id].kind], title(id))}</div><ol class="lines">${D.sources[id].lines.map((l, i) => { const c = cites[id + ":" + i]; return h`<li class="${c ? "on" : ""}"><span>${i + 1}</span><span>${l}</span><span class="refs">${c && refs(c, "u" + i)}</span></li>`; })}</ol></section>`}</div>`);
  }

  /* ---------------------------------------------------------------- settings */
  const PANES = [["", "Assumptions", "sliders-horizontal"], ["checks", "Checks", "shield-check"], ["jobs", "Jobs", "layers"], ["access", "Access", "key-round"], ["log", "Audit log", "history"]];
  const GUARD = { blocked_steps_not_planned: "Blocked or duplicate steps never reach the plan", low_volume_left_alone: "Steps under the minimum hours are left alone", no_api_left_alone: "Simple steps on systems with no API are left alone", dependencies_respected: "A step never ships before the one it follows", sprint_capacity_respected: "No sprint goes over its build days", no_publish_with_open_estimates: "A report with open numbers can\u2019t be published", only_client_confirms: "Only the client confirms a number", override_needs_a_reason: "A changed recommendation needs a reason", publish_when_settled: "A settled report can be published", edit_withdraws_published_report: "An edit withdraws a published report" };
  const CAN = { "step.ship": "Mark a step live", "replan.send": "Propose and send a re-plan", "replan.approve": "Approve a re-plan", "measure.run": "Measure now", "errors.manage": "Retry or drop failed jobs", "settings.edit": "Change service settings", read: "See results", "worker.run": "Run due jobs", "ops.read": "See jobs, integrations and the audit log", "logs.read": "See logs" };
  const tableCard = (icon, title, cols, rows, end) => h`<section class="card flush"><div class="card-head">${chip(icon, title)}${end}</div><div class="scroll"><table>${cols && h`<thead><tr>${cols.map((c) => h`<th class="${c[0] === ">" ? "r" : ""}">${c.replace(">", "")}</th>`)}</tr></thead>`}<tbody>${rows}</tbody></table></div></section>`;
  const mark = (ok) => ok ? h`<span class="good">${ic("circle-check")}<span class="vh">Yes</span></span>` : h`<span class="muted" style="opacity:.55">${ic("minus")}<span class="vh">No</span></span>`;
  function settings() {
    const st = S.settings, off = client() && new Raw("disabled"), num1 = (k, t, step) => h`<label>${t}<input type="number" min="0" step="${step || 1}" data-c="setting" data-k="${k}" data-f="x${k}" value="${st[k]}" ${off}></label>`;
    const pane = {
      "": () => h`<section class="card"><div class="card-head">${chip("wallet", "Costs and capacity")}</div><div class="form">${num1("loaded_rate", "Staff cost, $ an hour")}${num1("day_rate", "Build cost, $ a day", 50)}${num1("sprint_days", "Build days in 30 days")}${num1("min_hours", "Leave steps under, hours")}</div></section>
        <section class="card"><div class="card-head">${chip("gauge", "Fit score weights")}</div><div class="form">${[["decision", "Decision"], ["inputs", "Input"], ["systems", "Systems"], ["volume", "Volume"]].map(([k, t]) => h`<label>${t}<input type="number" min="0" max="100" data-c="weight" data-k="${k}" data-f="w${k}" value="${st.weights[k]}" ${off}></label>`)}</div></section>
        ${tableCard("zap", "Solutions", ["Solution", ">Automates", ">Build days", ">Running cost"], ["workflow", "agent", "assist"].map((k) => { const P = D.picks[k]; return h`<tr><td><span class="cellx">${tile(k)}<b>${P.label}</b></span></td><td class="r nw">${Math.round(P.share * 100)}%<span class="sub">${Math.round(P.share_range[0] * 100)} to ${Math.round(P.share_range[1] * 100)}%</span></td><td class="r nw">${P.base_days}<span class="sub">+1 per extra system</span></td><td class="r nw">${P.run_year ? usd(P.run_year) + " a year" : "$" + P.run_per_item.toFixed(2) + " an item"}</td></tr>`; }))}`,
      checks: () => h`${tableCard("shield-check", "Planted mistakes", null, D.evals.planted.map((p) => h`<tr><td><button class="link" data-step="${p.step}" data-f="z${p.step}">${cap(p.mistake)}</button><span class="sub">${step(p.step).name}</span></td><td class="r"><span class="badge ${p.caught ? "good" : "bad"}">${p.caught ? "Caught" : "Missed"}</span></td></tr>`), h`<span class="muted small end">Correct steps blocked: ${D.evals.false_alarms.join(", ") || "none"}</span>`)}
        ${tableCard("scale", "Rules", null, Object.keys(D.evals.guards).map((k) => h`<tr><td>${GUARD[k] || k}</td><td class="r"><span class="badge ${D.evals.guards[k] ? "good" : "bad"}">${D.evals.guards[k] ? "Holds" : "Broken"}</span></td></tr>`))}`,
      jobs: () => h`${tableCard("triangle-alert", "Incidents", null, V.incidents.map((e) => h`<tr><td><b>${e.action === "job.dead" ? "Failed four times" : e.action === "job.retry" ? "Retried by " + person(e.actor) : "Dropped by " + person(e.actor)}</b>${e.detail.error && h`<span class="sub">${e.detail.error}</span>`}</td><td class="r nw muted">${e.at}</td></tr>`))}
        ${tableCard("layers", "Jobs", ["Job", ">Tries", "Status", ">Created"], V.jobs.map((j) => h`<tr><td><b>${j.kind}</b><span class="sub">${j.key}</span></td><td class="r">${j.attempts}</td><td><span class="badge ${j.status === "done" ? "good" : j.status === "dead" ? "bad" : ""}">${cap(j.status)}</span></td><td class="r nw muted">${j.at}</td></tr>`))}
        ${tableCard("plug", "Integrations", ["Name", "Mode", ">Calls"], V.integrations.map((i) => h`<tr><td><b>${i.name}</b><span class="sub"><code>${i.env.join(", ")}</code></span></td><td><span class="badge">${i.mode}</span></td><td class="r">${i.calls}</td></tr>`))}`,
      access: () => tableCard("key-round", "Access", ["Action"].concat(V.matrix.roles), Object.keys(V.matrix.actions).map((a) => h`<tr><td><b>${CAN[a] || a}</b></td>${V.matrix.actions[a].map((v) => h`<td>${mark(v)}</td>`)}</tr>`)),
      log: () => h`${S.log.length > 0 && tableCard("history", "This session", null, S.log.slice().reverse().slice(0, 50).map((l) => h`<tr><td><span class="cellx"><span class="avatar">${initials(D.people[l.who].name)}</span><span><b>${l.what}</b><span class="sub">${D.people[l.who].name}</span></span></span></td></tr>`))}
        ${tableCard("shield-check", "Delivery service", ["Action", "Detail", ">When"], V.audit.map((e) => { const d = e.detail || {}, t = d.why || d.external_id || d.error || (d.from !== undefined ? d.from + " to " + d.to : "") || (d.moves && d.moves.map((m) => m.step + " " + m.from + " to " + m.to).join(", ")) || d.replan || ""; return h`<tr><td class="nw"><span class="badge ${e.action === "refused" ? "bad" : e.action === "flag" ? "warn" : "accent"}">${e.action}</span><span class="sub">${person(e.actor)}, ${e.target}</span></td><td>${t}</td><td class="r nw muted">${e.at}<span class="sub"><code>${e.hash.slice(0, 8)}</code></span></td></tr>`; }), h`<span class="badge end ${V.verify.ok ? "good" : "bad"}">${V.verify.ok ? "Chain intact" : "Broken at " + V.verify.broken_at}</span>`)}`,
    };
    const sub = Object.prototype.hasOwnProperty.call(pane, U.sub) ? U.sub : "";
    paint($("#view"), h`${head("Settings")}<div class="split">${subnav("Settings", PANES.map(([v, t, i]) => ["#settings" + (v && "/" + v), i, t, null, v === sub]))}<div class="stack" style="min-width:0">${pane[sub]()}</div></div>`);
  }

  /* ---------------------------------------------------------------- routes. Older links keep working */
  const OLD = { matrix: "overview", roadmap: "plan", evals: "settings/checks", admin: "settings/jobs" };
  function route() {
    let path = location.hash.slice(1).split("?")[0] || "overview";
    if (OLD[path] || location.hash.includes("?")) { path = OLD[path] || path; history.replaceState(null, "", "#" + path); }
    const [v, sub] = path.split("/");
    if (v === "step" || (v === "overview" && sub)) { U.view = v === "step" ? "map" : v; U.sub = ""; U.step = step(sub) ? sub : null; } else {
      const next = v === "settings" || v === "blueprint" || VIEWS.some((x) => x[0] === v) ? v : "overview";
      if (U.view !== next || U.sub !== (sub || "")) U.step = null;
      U.view = next; U.sub = sub || "";
    }
  }
  const TITLE = { ...Object.fromEntries(VIEWS), settings: "Settings", blueprint: "Blueprint" };
  function render() {
    header();
    ({ overview, map, plan: planView, blueprint: blueprintView, report, delivery, sources, settings })[U.view]();
    drawer();
    document.title = (U.view === "overview" ? "" : TITLE[U.view] + ", ") + "Waypoint";
  }
  function select(id, from) {
    if (id && !U.step) opener = from;
    U.step = id;
    const base = { map: ["#map", "#step/"], overview: ["#overview", "#overview/"] }[U.view];
    if (base) history.replaceState(null, "", id ? base[1] + id : base[0]);
    $$("#view [data-step][aria-pressed]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.step === id)));
    drawer();
  }

  /* ---------------------------------------------------------------- actions */
  const edit = (id, change) => { S.edits[id] = { ...(S.edits[id] || {}), ...change }; };
  const RANGE = { volume: [0, 100000], minutes: [0, 2400], loaded_rate: [1, 1000], day_rate: [1, 10000], sprint_days: [1, 90], min_hours: [0, 200] };
  const unit = { volume: " a month", minutes: " minutes" };
  function setNumber(id, k, v) {
    commit(`${step(id).name}: ${num(v)}${unit[k]}`, () => { edit(id, { [k]: { value: v, by: S.user } }); if (client()) delete S.asked[id + ":" + k]; });
  }
  function confirmStep(id) {
    const wrong = $$("[aria-invalid]").find((x) => x.dataset.id === id);
    if (wrong) { wrong.focus(); return toast("Correct the number first"); }
    const s = step(id);
    commit(`${client() ? "Confirmed" : "Assumed"}: ${s.name}`, () => { edit(id, { volume: { value: s.volume, by: S.user }, minutes: { value: s.minutes, by: S.user } }); if (client()) ["volume", "minutes"].forEach((k) => delete S.asked[id + ":" + k]); });
  }
  const consultant = (f) => (d, el) => client() ? toast("Only " + person("alex") + " can do that") : f(d, el);
  const redraft = () => { store(); planView(); };
  const act = {
    undo: goBack,
    reset() { const user = S.user; remember("Started over", Object.keys(fresh()).filter((k) => k !== "user")); S = fresh(); S.user = user; recompute(); store(); select(null); render(); toast("Started over", true); },
    close: () => select(null),
    mode(d) { U.mode = d.v; if (d.v === "load") U.step = null; history.replaceState(null, "", U.step ? "#step/" + U.step : "#map"); render(); },
    stage(d) { U.stage = +d.v; render(); },
    filter(d) { U.filter = d.v; render(); },
    as(d) { S.user = d.v; $(".me").open = false; store(); render(); },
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
    n8n, csv, print: () => window.print(),
    publish: consultant(() => { if (!W.blockers(A.steps).length && fits()) commit("Published to " + person("rita"), () => { S.published = { by: S.user }; }, { keeps: true }); }),
  };
  const bad = (el, text) => { el.setAttribute("aria-invalid", "true"); toast(text); };
  const changed = {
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

  // A field changes just before the click that left it. Drawing the page then would take the button away
  // from under the pointer, so the change waits for that click and runs first.
  let pressing = false, waiting = null;
  const flush = () => { const f = waiting; waiting = null; if (f) f(); };
  document.addEventListener("pointerdown", () => { pressing = true; }, true);
  ["pointerup", "pointercancel", "keyup"].forEach((t) => document.addEventListener(t, () => { pressing = false; setTimeout(flush); }, true));
  document.addEventListener("keydown", () => { if (waiting) pressing = true; }, true);   // the button under a key must stay until it is released
  document.addEventListener("click", (e) => {
    const demo = $(".me[open]");
    if (demo && !demo.contains(e.target)) demo.open = false;
    const t = e.target.closest("[data-a],[data-step]");
    flush();
    if (!t || t.disabled) return;
    if (t.dataset.a) return act[t.dataset.a](t.dataset, t);
    select(U.step === t.dataset.step ? null : t.dataset.step, t.dataset.f);
  });
  document.addEventListener("change", (e) => { const f = changed[e.target.dataset.c]; if (!f) return; const el = e.target, run = () => { el.removeAttribute("aria-invalid"); f(el, el.value === "" ? NaN : +el.value); }; flush(); waiting = run; if (!pressing || el.tagName !== "INPUT") setTimeout(() => { if (!pressing) flush(); }); });   // after the focus has moved on, so it is kept
  addEventListener("storage", (e) => {   // another tab of this page saved: go on from there, as the person this tab shows
    if (e.key !== KEY || !e.newValue) return;
    const user = S.user;
    try { if (!load(e.newValue)) return; } catch (err) { return; }
    S.user = user; undo = []; render();
  });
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
    if ((e.key === "Enter" || e.key === " ") && e.target.getAttribute && e.target.getAttribute("role") === "button") { e.preventDefault(); return e.target.dataset.step ? select(U.step === e.target.dataset.step ? null : e.target.dataset.step, e.target.dataset.f) : act[e.target.dataset.a](e.target.dataset); }
    if (e.key === "Escape") { const d = $(".me[open]"); if (d) { d.open = false; return $("summary", d).focus(); } if (U.step) return select(null); }
    if (typing) return;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") { e.preventDefault(); return goBack(); }
    if (U.view === "map" && !e.metaKey && !e.ctrlKey && (e.key === "j" || e.key === "k")) {
      const ids = A.steps.map((s) => s.id), i = ids.indexOf(U.step);
      select(ids[Math.max(0, Math.min(ids.length - 1, i + (e.key === "j" ? 1 : -1)))], null);
    }
  });
  /* ---------------------------------------------------------------- hover values: "title|line|line" in data-tip */
  const tip = $("#tip");
  function hint(el, x, y) {
    const [t, ...rest] = el.dataset.tip.split("|");
    paint(tip, h`<b>${t}</b>${rest.map((l) => h`<div>${l}</div>`)}`);
    const w = tip.offsetWidth, hh = tip.offsetHeight;
    tip.style.transform = `translate(${Math.max(8, Math.min(innerWidth - w - 8, x - w / 2))}px,${y - hh - 14 < 8 ? y + 20 : y - hh - 14}px)`;
    tip.classList.add("show");
  }
  const noHint = () => tip.classList.remove("show");
  document.addEventListener("pointermove", (e) => { const el = e.pointerType !== "touch" && e.target.closest && e.target.closest("[data-tip]"); if (el) hint(el, e.clientX, e.clientY); else noHint(); });
  document.addEventListener("focusin", (e) => { const el = e.target.closest("[data-tip]"); if (el && el.matches(":focus-visible")) { const b = el.getBoundingClientRect(); hint(el, b.left + b.width / 2, b.top); } else noHint(); });
  document.addEventListener("focusout", noHint);
  addEventListener("scroll", noHint, { passive: true });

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
    const wd = $("#view").clientWidth, first = !seenWidth;
    if (seenWidth === wd) return;
    seenWidth = wd;
    if (!first && U.view === "overview") drawBubbles();
    if (!first && $("#res")) drawPlan();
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
