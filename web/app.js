/* Waypoint demo. The checked steps come from Python; every edit re-runs web/scoring.js
   (kept identical to audit.py by a parity test), so scores, picks and the roadmap move live. */
(function () {
  "use strict";
  var D = window.WAYPOINT, W = window.WaypointScoring;
  W.init(D);
  var S = { user: "alex", view: "map", step: null, src: "SOP-1", edits: {}, settings: JSON.parse(JSON.stringify(D.settings)), log: [], published: null, A: null };
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var usd = function (v) { return "$" + Math.round(v).toLocaleString("en-US"); };
  var COL = { workflow: ["var(--wf)", "var(--wf-soft)"], agent: ["var(--ag)", "var(--ag-soft)"], assist: ["var(--as)", "var(--as-soft)"], leave: ["var(--lv)", "var(--lv-soft)"] };
  var SHORT = { workflow: "Make / Zapier", agent: "Claude agent", assist: "AI assists", leave: "Leave as is" };
  var LVL = { block: "Blocked", estimate: "Estimate", fixed: "Corrected", assumption: "Assumption" };
  function toast(t) { var el = $("#toast"); el.textContent = t; el.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(function () { el.classList.remove("show"); }, 2800); }
  function recompute() { S.A = W.build(D.checked, S.edits, S.settings); }
  function step(id) { return S.A.steps.filter(function (s) { return s.id === id; })[0]; }
  function name(u) { return D.people[u].name; }
  function client() { return D.people[S.user].role === "client"; }
  function edit(id, key, val, what) {
    (S.edits[id] = S.edits[id] || {})[key] = val;
    if (S.published) { S.published = null; what += " The published report was withdrawn; publish again when ready."; }
    S.log.push({ who: S.user, what: what }); recompute(); toast(what); render();
  }
  function live(s) { return !s.excluded; }
  function totals() {
    var plan = [].concat.apply([], S.A.roadmap.sprints).map(step), v = 0, b = 0, h = 0, r = 0;
    plan.forEach(function (s) { v += s.score.value; b += s.score.build; h += s.score.saved; r += s.score.run; });
    return { value: v, build: b, hours: h, run: r, payback: v - r > 0 ? b / ((v - r) / 12) : null, n: plan.length };
  }
  function srcLine(ref) { return ref ? D.sources[ref.source].lines[ref.line] : null; }
  function cite(ref) { return ref ? ref.source + " · line " + (ref.line + 1) : ""; }

  /* ------------------------------------------------------------ chrome */
  function chrome() {
    $("#client").textContent = D.client.name;
    $("#who").innerHTML = ["alex", "rita"].map(function (u) { return '<button data-user="' + u + '" class="' + (S.user === u ? "on" : "") + '" title="' + esc(D.people[u].title) + '">' + esc(name(u).split(" ")[0]) + " · " + (u === "alex" ? "Consultant" : "Client") + "</button>"; }).join("");
    document.querySelectorAll("#nav a").forEach(function (a) { a.classList.toggle("on", a.dataset.v === S.view); });
    var b = W.blockers(S.A.steps), t = totals();
    $("#status").innerHTML = (S.published ? '<span class="st pub">Published to ' + esc(D.people.rita.name.split(" ")[0]) + "</span>" : '<span class="st draft">Draft</span>') +
      "<span>" + (b.length ? b.length + " thing" + (b.length !== 1 ? "s" : "") + ' to settle before the report can go out · <a href="#report">see what</a>' : S.published ? "Any edit withdraws it." : "Ready to publish") + "</span>" +
      '<span class="kpi"><span>Plan saves <b>' + Math.round(t.hours) + " h</b>/month</span><span>worth <b>" + usd(t.value) + "</b>/yr</span><span>build <b>" + usd(t.build) + "</b></span><span>payback <b>" + (t.payback ? t.payback.toFixed(1) + " mo" : "—") + "</b></span></span>";
  }

  /* ------------------------------------------------------------ process map */
  function cols(wf) {   // one column per step, in the order work flows (a step after what it depends on)
    var steps = S.A.steps.filter(function (s) { return s.workflow === wf.id; }), depth = {};
    for (var n = 0; n < steps.length; n++) steps.forEach(function (s) {
      var c = 0; (s.after || []).forEach(function (d) { if (depth[d] != null) c = Math.max(c, depth[d] + 1); }); depth[s.id] = c;
    });
    var order = steps.slice().sort(function (a, b) { return depth[a.id] - depth[b.id] || (a.id < b.id ? -1 : 1); }), col = {};
    order.forEach(function (s, i) { col[s.id] = i; });
    return { steps: steps, col: col, n: steps.length };
  }
  function nodeHTML(s, c) {
    var sc = s.score, cl = COL[sc.pick], counts = {};
    s.problems.forEach(function (p) { counts[p.level] = (counts[p.level] || 0) + 1; });
    return '<button class="node' + (S.step === s.id ? " sel" : "") + (s.excluded ? " ex" : "") + '" data-step="' + s.id + '" style="--c:' + cl[0] + ";--cs:" + cl[1] + ";grid-column:" + (c + 1) + '">' +
      '<div class="id">' + s.id + (s.excluded ? (s.duplicate_of ? " · duplicate of " + s.duplicate_of : " · left out") : "") + '</div><div class="nm">' + esc(s.name) + '</div><div class="meta"><span class="pk">' + SHORT[sc.pick] + '</span><span class="num">' + sc.hours + ' h/mo</span><span class="rd ' + sc.risk + '" title="' + sc.risk + ' risk"></span>' + (sc.value ? '<span class="num">' + usd(sc.value) + "/yr</span>" : "") + "</div>" +
      (Object.keys(counts).length ? '<div class="badges">' + Object.keys(counts).map(function (k) { return '<span class="bd ' + k + '">' + counts[k] + " " + LVL[k].toLowerCase() + "</span>"; }).join("") + "</div>" : "") + "</button>";
  }
  function renderMap() {
    var h = '<h1>How Halden works today</h1><p class="sub">Claude mapped these workflows from the SOPs and interviews. Code checked every step against the sources, scored it and picked what to build. Click a step to see the evidence and change anything.</p>';
    h += '<div class="legend">' + Object.keys(SHORT).map(function (k) { return '<span><i class="sw" style="background:' + COL[k][0] + '"></i>' + esc(D.picks[k].label) + "</span>"; }).join("") + '<span><i class="rd low"></i> low <i class="rd medium"></i> medium <i class="rd high"></i> high risk</span></div>';
    D.workflows.forEach(function (wf) {
      var c = cols(wf), hrs = 0, val = 0;
      c.steps.forEach(function (s) { if (live(s)) { hrs += s.score.hours; val += s.score.value; } });
      h += '<section class="wf" data-wf="' + wf.id + '"><header><h2>' + esc(wf.name) + '</h2><span class="tot">Today <b>' + Math.round(hrs) + " h</b>/month · recoverable <b>" + usd(val) + '</b>/yr</span></header><div class="lanes"><svg class="wires"></svg>' +
        wf.lanes.map(function (ln) {
          return '<div class="lane"><div class="ln">' + esc(ln) + '</div><div class="track" style="--cols:' + c.n + '">' + c.steps.filter(function (s) { return s.lane === ln; }).map(function (s) { return nodeHTML(s, c.col[s.id]); }).join("") + "</div></div>";
        }).join("") + "</div></section>";
    });
    $("#view").innerHTML = h;
    requestAnimationFrame(wires);
  }
  function wires() {
    document.querySelectorAll(".wf").forEach(function (sec) {
      var box = sec.querySelector(".lanes"), svg = sec.querySelector("svg.wires"), r0 = box.getBoundingClientRect(), p = "";
      S.A.steps.filter(function (s) { return s.workflow === sec.dataset.wf; }).forEach(function (s) {
        (s.after || []).forEach(function (d) {
          var a = sec.querySelector('[data-step="' + d + '"]'), b = sec.querySelector('[data-step="' + s.id + '"]');
          if (!a || !b) return;
          var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
          var x1 = ra.right - r0.left, y1 = ra.top + ra.height / 2 - r0.top, x2 = rb.left - r0.left, y2 = rb.top + rb.height / 2 - r0.top, mx = (x1 + x2) / 2;
          p += '<path d="M' + x1 + " " + y1 + " C" + mx + " " + y1 + " " + mx + " " + y2 + " " + (x2 - 6) + " " + y2 + '" stroke="#9aa3bd" stroke-width="1.6" fill="none"/><path d="M' + (x2 - 8) + " " + (y2 - 4) + " L" + (x2 - 1) + " " + y2 + " L" + (x2 - 8) + " " + (y2 + 4) + 'Z" fill="#9aa3bd"/>';
        });
      });
      svg.setAttribute("width", r0.width); svg.setAttribute("height", r0.height); svg.innerHTML = p;
    });
  }

  /* ------------------------------------------------------------ step drawer */
  function drawer() {
    var el = $("#drawer"), s = S.step && step(S.step);
    document.body.classList.toggle("drawer-open", !!s);
    el.classList.toggle("open", !!s);
    if (!s) { el.innerHTML = ""; return; }
    var sc = s.score, cl = COL[sc.pick], wf = D.workflows.filter(function (w) { return w.id === s.workflow; })[0];
    var h = '<div class="dh"><button class="x" data-act="close" title="Close (Esc)">✕</button><div class="lbl">' + s.id + " · " + esc(wf.name) + " · " + esc(s.lane) + "</div><h2>" + esc(s.name) + "</h2></div>";
    if (s.problems.length) h += '<div class="dsec"><div class="lbl">What the checks found</div><ul class="probs">' + s.problems.map(function (p) {
      var act = "";
      if (p.level === "block" && p.text.indexOf("The quoted evidence") === 0 && s.evidence_suggest && !client())
        act = '<div class="act"><button class="btn sm primary" data-act="use-source" data-src="' + s.evidence_suggest.source + '" data-line="' + s.evidence_suggest.line + '">Use ' + s.evidence_suggest.source + " line " + (s.evidence_suggest.line + 1) + '</button></div><div class="quote" style="margin-top:6px">“' + esc(s.evidence_suggest.text) + "”</div>";
      ["volume", "minutes"].forEach(function (k) {
        var sug = s[k + "_suggest"];
        if (p.text.indexOf("The " + k + " quote") === 0 && sug) act = '<div class="act"><button class="btn sm primary" data-act="set-num" data-k="' + k + '" data-v="' + sug.value + '">Use ' + sug.value + " from " + sug.source + "</button></div>";
        if (p.level === "estimate" && p.text.indexOf(s[k] + (k === "volume" ? " a month" : " minutes")) === 0 && client()) act = '<div class="act"><button class="btn sm client" data-act="confirm">Confirm both numbers</button></div>';
      });
      return '<li class="' + p.level + '"><b>' + LVL[p.level] + ".</b> " + esc(p.text) + act + "</li>";
    }).join("") + "</ul></div>";
    h += '<div class="dsec"><div class="lbl">Evidence</div>' + (s.source ? '<div class="quote">“' + esc(srcLine(s.source)) + "”<small>" + esc(D.sources[s.source.source].title) + " · line " + (s.source.line + 1) + "</small></div>" : '<p style="color:var(--high);margin:0;font-size:13px">No line in the sources backs this step yet.</p>') + "</div>";
    h += '<div class="dsec"><div class="lbl">Numbers</div><div class="nums">' + ["volume", "minutes"].map(function (k) {
      var c = s.confirmed[k], ref = s[k + "_source"];
      var st = c === true ? "From " + cite(ref) : c ? (D.people[c].role === "client" ? "Confirmed by " + name(c) : name(c) + "’s estimate") : "Estimate, not in the sources";
      return '<div class="nb"><div class="v">' + s[k] + '</div><div class="s">' + (k === "volume" ? "a month" : "minutes each") + '</div><div class="s ' + (c ? "ok" : "no") + '">' + esc(st) + '</div><div style="margin-top:6px;display:flex;gap:4px"><input type="number" min="1" id="in-' + k + '" value="' + s[k] + '"><button class="btn sm" data-act="set-num" data-k="' + k + '">Set</button></div></div>';
    }).join("") + '</div><p style="font-size:12px;color:var(--mute);margin:8px 0 0">' + (client() ? "Numbers you set or confirm count as confirmed by Halden." : "Numbers you set show in the report as your assumptions until Rita confirms them.") + "</p></div>";
    var w = S.settings.weights, apis = s.systems.map(function (t) { return D.tools[t].api; });
    var parts = [["Decision", w.decision * { rule: 1, extract: 0.7, judgement: 0 }[s.decision], w.decision, s.decision], ["Inputs", w.inputs * { structured: 1, semi: 0.6, unstructured: 0.4 }[s.inputs], w.inputs, s.inputs],
      ["Systems", w.systems * (apis.every(Boolean) ? 1 : apis.some(Boolean) ? 0.5 : 0), w.systems, apis.every(Boolean) ? "all have APIs" : "missing APIs"], ["Volume", w.volume * (s.volume >= 100 ? 1 : s.volume >= 50 ? 0.7 : s.volume >= 20 ? 0.4 : 0.1), w.volume, s.volume + "/mo"]];
    h += '<div class="dsec"><div class="lbl">Automation fit ' + sc.fit + '/100</div><div class="bars">' + parts.map(function (p) { return '<div class="b"><span>' + p[0] + ' <small style="color:var(--faint)">' + esc(p[3]) + '</small></span><div class="t"><i style="width:' + (100 * p[1] / p[2]) + '%"></i></div><span class="num">' + Math.round(p[1]) + "</span></div>"; }).join("") + "</div>" +
      '<div class="chips" style="margin-top:8px">' + s.systems.map(function (t) { return '<span class="chip' + (D.tools[t].api ? "" : " noapi") + '">' + esc(t) + (D.tools[t].api ? "" : " · no API") + "</span>"; }).join("") + s.flags.map(function (f) { return '<span class="chip" style="background:var(--bad-soft);color:#991b1b">' + f.replace("_", " ") + "</span>"; }).join("") + "</div></div>";
    h += '<div class="dsec"><div class="lbl">Recommendation</div><div class="pickbox" style="--c:' + cl[0] + ";--cs:" + cl[1] + '"><b>' + esc(D.picks[sc.pick].label) + "</b>" + (s.override ? " (changed by the consultant)" : "") + '<div style="font-size:13px;margin-top:3px">' + esc(sc.why) + '</div></div><div class="kv" style="margin-top:10px">' +
      "<span>Hours saved</span><b class=num>" + sc.saved + " h/month</b><span>Worth</span><b class=num>" + usd(sc.value) + "/yr</b><span>Build</span><b class=num>" + sc.days + " days · " + usd(sc.build) + "</b><span>Running</span><b class=num>" + usd(sc.run) + "/yr</b><span>Payback</span><b class=num>" + (sc.payback ? sc.payback + " months" : "—") + "</b><span>Risk</span><b>" + sc.risk + "</b></div>";
    if (!client()) h += '<div class="ovr" style="margin-top:12px"><div class="lbl">Change the recommendation</div><select id="ovr-pick">' + Object.keys(D.picks).map(function (k) { return '<option value="' + k + '"' + (k === sc.pick ? " selected" : "") + ">" + esc(D.picks[k].label) + "</option>"; }).join("") + '</select><textarea id="ovr-why" rows="2" placeholder="Why? This sentence goes into the report.">' + esc(s.override ? s.override[1] : "") + '</textarea><div style="display:flex;gap:6px;margin-top:6px"><button class="btn sm primary" data-act="override">Save recommendation</button>' + (s.override ? '<button class="btn sm" data-act="clear-override">Back to the rule</button>' : "") + '<button class="btn sm" data-act="exclude" style="margin-left:auto">' + ((S.edits[s.id] || {}).exclude ? "Bring back" : "Leave out of the audit") + "</button></div></div>";
    h += "</div>";
    el.innerHTML = h;
  }

  /* ------------------------------------------------------------ opportunities */
  function renderMatrix() {
    var st = S.A.steps.filter(function (s) { return live(s) && s.score.pick !== "leave"; });
    var Wd = 720, H = 440, L = 64, B = 44, mxV = Math.max.apply(null, st.map(function (s) { return s.score.value; })) * 1.12, mxD = Math.max.apply(null, st.map(function (s) { return s.score.days; })) + 1;
    var X = function (d) { return L + (Wd - L - 16) * d / mxD; }, Y = function (v) { return 14 + (H - 14 - B) * (1 - v / mxV); };
    var mid = { d: mxD / 2, v: mxV / 2 };
    var g = '<svg viewBox="0 0 ' + Wd + " " + H + '" width="100%" role="img" aria-label="Value against effort">';
    g += '<rect x="' + L + '" y="14" width="' + (X(mid.d) - L) + '" height="' + (Y(mid.v) - 14) + '" fill="rgba(47,91,234,.06)"/>';
    [["Quick wins", L + 10, 32], ["Big bets", X(mid.d) + 10, 32], ["Fill-ins", L + 10, H - B - 10], ["Not now", X(mid.d) + 10, H - B - 10]].forEach(function (q) { g += '<text class="q" x="' + q[1] + '" y="' + q[2] + '">' + q[0] + "</text>"; });
    g += '<line x1="' + X(mid.d) + '" x2="' + X(mid.d) + '" y1="14" y2="' + (H - B) + '" stroke="#dfe4ef" stroke-dasharray="4 4"/><line x1="' + L + '" x2="' + (Wd - 16) + '" y1="' + Y(mid.v) + '" y2="' + Y(mid.v) + '" stroke="#dfe4ef" stroke-dasharray="4 4"/>';
    g += '<line x1="' + L + '" x2="' + (Wd - 16) + '" y1="' + (H - B) + '" y2="' + (H - B) + '" stroke="#9aa3bd"/><line x1="' + L + '" x2="' + L + '" y1="14" y2="' + (H - B) + '" stroke="#9aa3bd"/>';
    for (var d = 0; d <= mxD; d += 2) g += '<text x="' + X(d) + '" y="' + (H - B + 16) + '" text-anchor="middle">' + d + "</text>";
    [0, 0.25, 0.5, 0.75, 1].forEach(function (f) { g += '<text x="' + (L - 8) + '" y="' + (Y(mxV * f) + 4) + '" text-anchor="end">' + usd(mxV * f / 1000).replace("$", "$") + "k</text>"; });
    g += '<text x="' + ((L + Wd) / 2) + '" y="' + (H - 6) + '" text-anchor="middle">Build days</text><text transform="rotate(-90)" x="' + (-(H - B) / 2) + '" y="14" text-anchor="middle">Value per year</text>';
    var labels = [];
    st.slice().sort(function (a, b) { return b.score.value - a.score.value; }).forEach(function (s) {
      var r = 6 + Math.sqrt(s.score.saved) * 2.2, blocked = s.problems.some(function (p) { return p.level === "block"; });
      g += '<circle data-step="' + s.id + '" cx="' + X(s.score.days) + '" cy="' + Y(s.score.value) + '" r="' + r + '" fill="' + COL[s.score.pick][0] + '" fill-opacity="' + (blocked ? 0.25 : 0.8) + '" stroke="#fff" stroke-width="1.5"' + (blocked ? ' stroke-dasharray="3 2"' : "") + "><title>" + esc(s.id + " " + s.name + ": " + usd(s.score.value) + "/yr, " + s.score.days + " days") + "</title></circle>";
      var lx = X(s.score.days) + r + 4, ly = Y(s.score.value) + 4, anchor = "start";
      while (labels.some(function (l) { return Math.abs(l[0] - lx) < 40 && Math.abs(l[1] - ly) < 13; })) ly += 14;   // keep labels apart
      labels.push([lx, ly]);
      g += '<text x="' + lx + '" y="' + ly + '" text-anchor="' + anchor + '" style="fill:var(--ink2);font-weight:600">' + s.id + "</text>";
    });
    g += "</svg>";
    var ranked = st.slice().sort(function (a, b) { return b.score.priority - a.score.priority; });
    var h = '<h1>Where the time goes back</h1><p class="sub">Each circle is a step worth building: value per year against build days, sized by hours saved a month. Faded circles are blocked until their sources are fixed.</p><div class="mx"><div class="card">' + g + '</div><div class="card"><h2>Ranked by return</h2><p class="sub" style="font-size:12.5px">Net value per year for each dollar of build.</p><ol class="rank">' +
      ranked.map(function (s) { return '<li data-step="' + s.id + '"><i class="sw" style="background:' + COL[s.score.pick][0] + '"></i><span><b>' + s.id + "</b> " + esc(s.name) + '</span><span class="v">' + s.score.priority.toFixed(2) + "×</span></li>"; }).join("") + "</ol></div></div>";
    $("#view").innerHTML = h;
  }

  /* ------------------------------------------------------------ roadmap */
  function renderRoadmap() {
    var R = S.A.roadmap, t = totals();
    var card = function (id) {
      var s = step(id), deps = (s.after || []).filter(function (d) { var x = step(d); return x && x.score.pick !== "leave" && live(x); });
      return '<div class="rc" data-step="' + id + '" style="--c:' + COL[s.score.pick][0] + '"><div class="nm">' + esc(s.name) + '</div><div class="m"><span class="num">' + s.score.days + ' days</span><span class="num">' + usd(s.score.value) + '/yr</span><span>' + SHORT[s.score.pick] + "</span></div>" + (deps.length ? '<div class="dep">after ' + deps.join(", ") + "</div>" : "") + "</div>";
    };
    var h = '<h1>The next 90 days</h1><p class="sub">Highest return first, a step after the steps it depends on, and no more than ' + S.settings.sprint_days + ' build days in each 30-day sprint. Change the capacity under Rubric.</p>';
    h += '<div class="totals"><div><b>' + Math.round(t.hours) + ' h</b><span>staff time back each month</span></div><div><b>' + usd(t.value) + '</b><span>a year, at ' + usd(S.settings.loaded_rate) + "/hour</span></div><div><b>" + usd(t.build) + '</b><span>to build, at ' + usd(S.settings.day_rate) + "/day</span></div><div><b>" + (t.payback ? t.payback.toFixed(1) + " months" : "—") + "</b><span>payback on the plan</span></div></div>";
    h += '<div class="rm">' + R.sprints.map(function (sp, k) {
      return '<div class="col"><h3><span>Days ' + (k * 30 + 1) + "–" + (k + 1) * 30 + '</span><span class="num" style="color:var(--mute)">' + R.used[k] + "/" + S.settings.sprint_days + ' days</span></h3><div class="cap"><i style="width:' + (100 * R.used[k] / S.settings.sprint_days) + '%"></i></div>' + (sp.map(card).join("") || '<p class="sub" style="font-size:12.5px">Nothing fits here.</p>') + "</div>";
    }).join("");
    var waiting = S.A.steps.filter(function (s) { return live(s) && s.score.pick !== "leave" && s.problems.some(function (p) { return p.level === "block"; }); });
    var leave = S.A.steps.filter(function (s) { return live(s) && s.score.pick === "leave"; });
    h += '<div class="col"><h3><span>Later and not at all</span></h3><div class="cap"></div>' + R.later.map(card).join("") +
      (waiting.length ? '<div class="lbl" style="margin-top:8px">Waiting on a source</div>' + waiting.map(function (s) { return '<div class="rc" data-step="' + s.id + '" style="--c:var(--high)"><div class="nm">' + esc(s.name) + '</div><div class="dep">Fix its evidence to plan it</div></div>'; }).join("") : "") +
      '<div class="lbl" style="margin-top:8px">Leave as they are</div>' + leave.map(function (s) { return '<div class="rc" data-step="' + s.id + '" style="--c:var(--lv)"><div class="nm">' + esc(s.name) + '</div><div class="dep">' + esc(s.score.why) + "</div></div>"; }).join("") + "</div></div>";
    $("#view").innerHTML = h;
  }

  /* ------------------------------------------------------------ report */
  function renderReport() {
    var b = W.blockers(S.A.steps), t = totals(), R = S.A.roadmap;
    var h = '<div class="gate ' + (b.length ? "no" : "ok") + '"><div style="flex:1">' + (S.published ? "<b>Published.</b> Rita can read this version. Any edit withdraws it." : b.length ? "<b>Not ready to publish.</b> Every number must come from the sources, be confirmed by Halden, or be stated as your assumption." +
      "<ul>" + b.slice(0, 6).map(function (x) { return '<li><a data-step="' + x.step + '">' + x.step + "</a>: " + esc(x.text) + "</li>"; }).join("") + (b.length > 6 ? "<li>and " + (b.length - 6) + " more</li>" : "") + "</ul>" : "<b>Ready.</b> Nothing blocked; every number is sourced, confirmed or stated as an assumption.") + "</div>" +
      (client() ? "" : '<button class="btn primary" data-act="publish"' + (b.length || S.published ? " disabled" : "") + ">Publish to Rita</button>") + '<button class="btn" data-act="print">Print</button></div>';
    var plan = [].concat.apply([], R.sprints).map(step);
    var top = plan.slice().sort(function (a, c) { return c.score.value - a.score.value; }).slice(0, 5);
    var assumptions = [];
    S.A.steps.forEach(function (s) { if (!live(s)) return; ["volume", "minutes"].forEach(function (k) { assumptions.push({ s: s, k: k }); }); });
    h += '<article class="doc"><div style="font:600 12px var(--sans);letter-spacing:.08em;text-transform:uppercase;color:var(--wf)">AI opportunity audit</div><h1>' + esc(D.client.name) + ': where to automate first</h1><div class="meta">Prepared by ' + esc(D.people.alex.name) + " for " + esc(D.people.rita.name) + " · " + (S.published ? "published" : "draft") + "</div>";
    h += "<p>" + esc(D.summary) + "</p><p>The 90-day plan below gives back about <b>" + Math.round(t.hours) + " staff hours a month</b>, worth <b>" + usd(t.value) + "</b> a year at " + usd(S.settings.loaded_rate) + " an hour, for <b>" + usd(t.build) + "</b> of build work, so it pays back in about <b>" + (t.payback ? t.payback.toFixed(1) : "—") + " months</b>.</p>";
    h += "<h2>Top opportunities</h2><table><thead><tr><th>Step</th><th>Recommendation</th><th>Hours/mo</th><th>Value/yr</th><th>Payback</th></tr></thead><tbody>" + top.map(function (s) {
      return "<tr><td><b>" + esc(s.name) + '</b> <span class="ref" data-step="' + s.id + '">' + s.id + "</span></td><td>" + esc(D.picks[s.score.pick].label) + (s.override ? "<br><i>" + esc(s.override[1]) + "</i>" : "") + '</td><td class="r">' + s.score.saved + '</td><td class="r">' + usd(s.score.value) + '</td><td class="r">' + (s.score.payback ? s.score.payback + " mo" : "—") + "</td></tr>";
    }).join("") + "</tbody></table>";
    h += "<h2>The 90-day roadmap</h2><table><tbody>" + R.sprints.map(function (sp, k) { return "<tr><td style=\"width:120px\"><b>Days " + (k * 30 + 1) + "–" + (k + 1) * 30 + "</b></td><td>" + sp.map(function (id) { return esc(step(id).name); }).join("; ") + "</td></tr>"; }).join("") + (R.later.length ? "<tr><td><b>Later</b></td><td>" + R.later.map(function (id) { return esc(step(id).name); }).join("; ") + "</td></tr>" : "") + "</tbody></table>";
    var leave = S.A.steps.filter(function (s) { return live(s) && s.score.pick === "leave"; }), keep = S.A.steps.filter(function (s) { return live(s) && s.score.pick === "assist"; });
    h += "<h2>What should stay with people</h2><p>" + keep.map(function (s) { return "<b>" + esc(s.name) + "</b>: AI can prepare the work, " + esc(s.score.why.charAt(0).toLowerCase() + s.score.why.slice(1)); }).join(" ") + "</p>";
    h += "<h2>What not to automate</h2><p>" + leave.map(function (s) { return "<b>" + esc(s.name) + "</b>: " + esc(s.score.why); }).join(" ") + "</p>";
    h += '<h2>Where every number comes from</h2><table><thead><tr><th>Step</th><th>Number</th><th>Source</th></tr></thead><tbody>' + assumptions.map(function (x) {
      var s = x.s, c = s.confirmed[x.k], ref = s[x.k + "_source"];
      var src = c === true ? '<span class="ref">' + cite(ref) + "</span> “" + esc(srcLine(ref)) + "”" : c ? (D.people[c].role === "client" ? "Confirmed by " + esc(name(c)) : "<b>Assumption</b> by " + esc(name(c))) : '<span style="color:var(--high)">Not settled</span>';
      return "<tr><td>" + s.id + "</td><td class=r>" + s[x.k] + " " + (x.k === "volume" ? "/month" : "min") + "</td><td>" + src + "</td></tr>";
    }).join("") + "</tbody></table></article>";
    $("#view").innerHTML = h;
  }

  /* ------------------------------------------------------------ sources */
  function renderSources() {
    var cites = {};
    S.A.steps.forEach(function (s) { [s.source, s.volume_source, s.minutes_source].forEach(function (r) { if (r) { var k = r.source + ":" + r.line; (cites[k] = cites[k] || []).indexOf(s.id) < 0 && cites[k].push(s.id); } }); });
    var src = D.sources[S.src];
    var h = '<h1>Sources</h1><p class="sub">Everything the audit stands on: SOPs, interview notes and the tool list. Highlighted lines are cited by a step; click a tag to open it.</p><div class="src"><div class="srclist">' +
      Object.keys(D.sources).map(function (k) { var n = Object.keys(cites).filter(function (c) { return c.indexOf(k + ":") === 0; }).length; return '<button data-src="' + k + '" class="' + (k === S.src ? "on" : "") + '"><b>' + k + "</b> " + esc(D.sources[k].title.replace(/^(SOP|Interview): /, "")) + "<small>" + D.sources[k].kind + " · " + n + " line" + (n !== 1 ? "s" : "") + " cited</small></button>"; }).join("") +
      '<div class="card" style="margin-top:12px"><div class="lbl">Tools</div>' + Object.keys(D.tools).map(function (t) { return '<div style="font-size:12.5px;padding:3px 0"><b>' + esc(t) + "</b> " + (D.tools[t].api ? "" : '<span class="chip noapi">no API</span>') + '<div style="color:var(--mute)">' + esc(D.tools[t].what) + "</div></div>"; }).join("") + '</div></div><div class="card"><h2>' + esc(src.title) + "</h2>" +
      src.lines.map(function (l, i) { var c = cites[S.src + ":" + i] || []; return '<div class="sl' + (c.length ? " cited" : "") + '"><span class="n">' + (i + 1) + "</span><div>" + esc(l) + (c.length ? '<div class="tags">' + c.map(function (id) { return '<span data-step="' + id + '">' + id + "</span>"; }).join("") + "</div>" : "") + "</div></div>"; }).join("") + "</div></div>";
    $("#view").innerHTML = h;
  }

  /* ------------------------------------------------------------ rubric + evals */
  function renderSettings() {
    var f = function (k, label, help, step) { return '<div class="set"><div>' + label + "<small>" + help + '</small></div><input type="number" data-set="' + k + '" value="' + S.settings[k] + '" step="' + (step || 1) + '"' + (client() ? " disabled" : "") + "></div>"; };
    var h = '<h1>Rubric</h1><p class="sub">The numbers every score is built from. Change one and the map, the matrix, the roadmap and the report recompute at once, with the same code the tests check.' + (client() ? " Only the consultant can change them." : "") + '</p><div class="grid2"><div class="card"><h2>Money and capacity</h2>' +
      f("loaded_rate", "Loaded hourly rate ($)", "Salary plus overheads for the people doing the work") + f("day_rate", "Build day rate ($)", "What a day of building costs") + f("sprint_days", "Build days per sprint", "Capacity in each 30-day sprint") + f("min_hours", "Minimum hours a month", "Below this, a step is left as it is") + "</div>";
    h += '<div class="card"><h2>How a recommendation is picked</h2><ol style="font-size:13.5px;padding-left:18px;margin:8px 0 0">' +
      "<li>Under the minimum hours: leave it.</li><li>A system with no API and a simple rule-based step under 20 hours a month: leave it; screen-scraping is brittle.</li><li>A judgement call, or money with sensitive data: AI drafts, a person decides.</li><li>Unstructured input or reading documents: a Claude agent, with a person reviewing before anything is written.</li><li>Otherwise: a Make or Zapier workflow.</li></ol>" +
      '<h2 style="margin-top:16px">Fit score weights</h2><table class="t"><tbody>' + Object.keys(S.settings.weights).map(function (k) { return "<tr><td>" + k + '</td><td class="num">' + S.settings.weights[k] + "</td></tr>"; }).join("") + "</tbody></table></div></div>";
    if (S.log.length) h += '<div class="card" style="margin-top:16px"><h2>Changes</h2><table class="t"><tbody>' + S.log.slice().reverse().map(function (l) { return "<tr><td><b>" + esc(name(l.who)) + "</b></td><td>" + esc(l.what) + "</td></tr>"; }).join("") + "</tbody></table></div>";
    $("#view").innerHTML = h;
  }
  function renderEvals() {
    var E = D.evals, G = { blocked_steps_not_planned: "Blocked or duplicate steps never reach the roadmap", low_volume_left_alone: "Steps under the minimum hours are left alone", no_api_left_alone: "Steps on systems with no API are left alone", dependencies_respected: "A step is never planned before what it depends on", sprint_capacity_respected: "No sprint has more build days than its capacity", no_publish_with_open_estimates: "The report can't go out with unsettled numbers", only_client_confirms: "Only the client can confirm a number", override_needs_a_reason: "Changing a recommendation needs a reason", publish_when_settled: "Once everything is settled, it publishes", edit_withdraws_published_report: "Any edit withdraws a published report" };
    var h = '<h1>Evals</h1><p class="sub">Mistakes planted on purpose in the recorded model output. The run passes only if every one is caught, correct steps aren’t blocked, and the guardrails hold. <span class="chip" style="background:' + (E.ok ? "var(--ok-soft);color:var(--low)" : "var(--bad-soft);color:var(--high)") + '">' + (E.ok ? "passing" : "failing") + '</span></p><div class="grid2"><div class="card"><h2>Planted mistakes</h2><table class="t"><thead><tr><th>Step</th><th>Mistake</th><th></th></tr></thead><tbody>' +
      E.planted.map(function (p) { return '<tr><td><a data-step="' + p.step + '" style="cursor:pointer;text-decoration:underline">' + p.step + "</a></td><td>" + esc(p.mistake) + '</td><td class="' + (p.caught ? "yes" : "no") + '">' + (p.caught ? "caught" : "missed") + "</td></tr>"; }).join("") + '</tbody></table><p class="sub" style="font-size:12.5px">False alarms on correct steps: ' + (E.false_alarms.length ? esc(E.false_alarms.join(", ")) : "none") + '</p></div><div class="card"><h2>Guardrails</h2><table class="t"><tbody>' +
      Object.keys(E.guards).map(function (k) { return "<tr><td>" + esc(G[k] || k) + '</td><td class="' + (E.guards[k] ? "yes" : "no") + '">' + (E.guards[k] ? "holds" : "fails") + "</td></tr>"; }).join("") + "</tbody></table></div></div>";
    $("#view").innerHTML = h;
  }


  /* ------------------------------------------------------------ delivery: the audit's numbers against the client's systems */
  var V = D.service;
  function pct(x) { return (x > 0 ? "+" : "") + Math.round(x * 100) + "%"; }
  function weekLabel(w) { var d = new Date(w + "T00:00:00Z"); return d.getUTCDate() + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]; }
  function bars(ws) {   // weekly hours saved (bars) against the business case (dashed line)
    var Wd = 260, H = 70, mx = Math.max.apply(null, ws.map(function (w) { return Math.max(w.saved, w.forecast); })) * 1.2, bw = (Wd - 10) / ws.length;
    var y = function (v) { return H - 14 - (H - 22) * v / mx; }, g = "";
    ws.forEach(function (w, i) { var ok = w.saved >= w.forecast * 0.85; g += '<rect x="' + (6 + i * bw) + '" y="' + y(w.saved) + '" width="' + (bw - 8) + '" height="' + (H - 14 - y(w.saved)) + '" rx="3" fill="' + (ok ? "var(--wf)" : "var(--as)") + '"><title>' + weekLabel(w.week) + ": " + w.saved + " h saved, " + w.items + " items, " + w.exceptions + " to a person</title></rect>" + '<text x="' + (6 + i * bw + (bw - 8) / 2) + '" y="' + (H - 2) + '" text-anchor="middle">' + weekLabel(w.week) + "</text>"; });
    g += '<line x1="2" x2="' + (Wd - 2) + '" y1="' + y(ws[0].forecast) + '" y2="' + y(ws[0].forecast) + '" stroke="var(--ink)" stroke-dasharray="4 3" stroke-width="1.2"/>';
    return '<svg class="spark" viewBox="0 0 ' + Wd + " " + H + '" width="' + Wd + '" height="' + H + '">' + g + "</svg>";
  }
  function renderDelivery() {
    var B = V.benefits, rp = V.replans[0], last = V.reports[V.reports.length - 1];
    var meas = 0, fc = 0; B.forEach(function (b) { meas += b.measured_month || 0; fc += b.forecast_month; });
    var h = '<h1>Delivery and results</h1><p class="sub">The roadmap after the report went out. Noor ships each automation; every Monday at ' + String(V.settings.measure_hour).padStart(2, "0") + ':00 the service pulls its runs and counts the volumes of planned steps in Xero and Deputy, then sets them against the numbers the business case was built on. Demo run from Mon 7 Dec to ' + esc(V.now) + ".</p>";
    h += '<div class="totals"><div><b>' + B.length + ' live</b><span>automations from the first sprint</span></div><div><b>' + Math.round(meas) + " h</b><span>saved a month, measured (forecast " + Math.round(fc) + ' h)</span></div><div><b>' + V.flags.length + '</b><span>numbers the systems disproved</span></div><div><b>v' + last.version + "</b><span>of the report, " + esc(last.at) + "</span></div></div>";
    h += '<div class="card" style="margin-top:16px"><h2>Live automations: measured, not forecast</h2><p class="sub" style="font-size:12.5px">Bars are hours saved each week from the run logs (items handled minus items a person still had to handle). The dashed line is what the business case promised.</p><div class="live">' + B.map(function (b) {
      var w = b.weeks[b.weeks.length - 1], r = b.measured_month / b.forecast_month;
      return '<div class="lv" data-step="' + b.step + '" style="--c:' + COL[b.pick][0] + '"><div class="lvh"><span class="ref">' + b.step + '</span><b>' + esc(b.name) + '</b><span class="chip ' + (b.status === "live" ? "on" : "") + '">' + esc(b.status) + "</span></div>" +
        '<div class="lvm"><span><b class="num">' + b.measured_month + " h</b> a month measured</span><span><b class=\"num\">" + b.forecast_month + ' h</b> forecast</span><span class="' + (r < 0.85 ? "bad" : "good") + '"><b class="num">' + Math.round(r * 100) + "%</b> of plan</span></div>" + bars(b.weeks) +
        '<div class="lvf">' + esc(SHORT[b.pick]) + " · <span class=\"num\">" + esc(b.external_id) + "</span> · shipped " + esc(b.shipped_at) + (w.exception_rate > 0.2 ? '<div class="warn">People still handle ' + Math.round(w.exception_rate * 100) + "% of items: " + esc(w.note) + "</div>" : "") +
        (r > 1.5 ? '<div class="warn up">Worth more than planned: it handles about ' + Math.round(w.items * 52 / 12) + " items a month; the report assumed " + V.deviations.filter(function (d) { return d.step === b.step; })[0].report + ".</div>" : "") + "</div></div>";
    }).join("") + "</div></div>";
    h += '<div class="grid2" style="margin-top:16px"><div class="card"><h2>The report’s volumes against the client’s systems</h2><p class="sub" style="font-size:12.5px">A number is flagged when it is off by more than ' + Math.round(V.settings.tolerance * 100) + "% for " + V.settings.weeks_to_confirm + ' weeks in a row. The flag names who gave it.</p><table class="t dev"><thead><tr><th>Step</th><th class="r">Report</th><th>Given by</th><th class="r">Measured</th><th class="r">Off</th></tr></thead><tbody>' + V.deviations.map(function (d) {
      var w = d.weeks.slice(-2), avg = Math.round(w.reduce(function (a, x) { return a + x.monthly; }, 0) / w.length), off = (avg - d.report) / d.report, big = Math.abs(off) > V.settings.tolerance;
      return '<tr class="' + (big ? "big" : "") + '"><td><a data-step="' + d.step + '">' + d.step + '</a></td><td class="r num">' + d.report + "/mo</td><td>" + esc(d.source) + '</td><td class="r num">' + avg + '/mo<small>' + esc(d.where) + '</small></td><td class="r num">' + pct(off) + "</td></tr>";
    }).join("") + '</tbody></table></div><div class="card"><h2>What the service flagged</h2>' + V.flags.map(function (f) {
      return '<div class="flag ' + f.kind + '"><div class="fh"><span class="ref">' + f.step + "</span><b>" + (f.kind === "volume" ? "Volume disproved" : "Too many exceptions") + '</b><span class="when">week of ' + weekLabel(f.week) + "</span></div><div>" + esc(f.text.charAt(0).toUpperCase() + f.text.slice(1)) + ".</div></div>";
    }).join("") + "</div></div>";
    if (rp) {
      var cols = function (R, moved) { return '<div class="rpc">' + R.sprints.map(function (sp, k) { return '<div><div class="lbl">Days ' + (k * 30 + 1) + "–" + (k + 1) * 30 + "</div>" + sp.map(function (id) { var s = step(id); return '<div class="rpi' + (moved.indexOf(id) >= 0 ? " mv" : "") + '" style="--c:' + COL[s.score.pick][0] + '"><span class="ref">' + id + "</span> " + esc(s.name) + "</div>"; }).join("") + "</div>"; }).join("") + "</div>"; };
      var moved = rp.moves.map(function (m) { return m.step; });
      var ev = V.audit.filter(function (e) { return e.target === rp.id || e.action === "report.issued" || (e.action === "refused" && /replan/.test(e.target)); }).slice().reverse();
      h += '<div class="card" style="margin-top:16px"><div style="display:flex;align-items:center;gap:10px"><h2>Re-plan ' + rp.id + ": measured volumes re-order the remaining sprints</h2><span class=\"chip on\" style=\"margin-left:auto\">" + esc(rp._status) + '</span></div><p class="sub" style="font-size:12.5px">' + rp.because.map(function (b) { return b.step + " runs at about " + b.volume + " a month, so it is now worth " + usd(b.value) + " a year"; }).join("; ") + ". The consultant sends the re-plan, only the client approves it, and the new version of the report is emailed once.</p>" +
        '<div class="rpw"><div><div class="lbl" style="margin-bottom:6px">Version 1, as published</div>' + cols(rp.from, moved) + '</div><div class="arrow">→</div><div><div class="lbl" style="margin-bottom:6px">Version 2, approved</div>' + cols(rp.to, moved) + "</div></div>" +
        '<ol class="tl">' + ev.map(function (e) { if (e.action === "refused") return '<li class="no"><span class="num">' + esc(e.at) + "</span> <b>" + esc(V.users[e.actor].name) + "</b> was refused: " + esc(e.detail.why) + "</li>"; return "<li><span class=\"num\">" + esc(e.at) + "</span> <b>" + esc(e.actor === "measure" || e.actor === "system" ? "Service" : V.users[e.actor].name) + "</b> " + esc({ "replan.proposed": "proposed the re-plan", "replan.sent": "sent it to Rita", "replan.approved": "approved it", "report.issued": "emailed version 2 of the report (the first send timed out and was retried)" }[e.action] || e.action) + "</li>"; }).join("") + "</ol></div>";
    }
    $("#view").innerHTML = h;
  }

  /* ------------------------------------------------------------ admin */
  function renderAdmin() {
    var M = V.matrix, A = { "step.ship": "Mark a step live", "replan.send": "Send a re-plan", "replan.approve": "Approve a re-plan", "measure.run": "Run measurements now", "errors.manage": "Retry or drop failed jobs", "settings.edit": "Change settings", read: "Read" };
    var h = '<h1>Admin</h1><p class="sub">The jobs behind the delivery view, the integrations they call, who may do what, and the audit log. Jobs are idempotent (a key per step and week), retried with backoff, and parked in an error queue after four failures.</p>';
    h += '<div class="totals"><div><b>' + (V.counts.done || 0) + '</b><span>jobs done</span></div><div><b>' + (V.counts.dead || 0) + '</b><span>in the error queue</span></div><div><b>' + V.incidents.filter(function (e) { return e.action === "job.dead"; }).length + '</b><span>incident, retried by an admin</span></div><div><b class="' + (V.verify.ok ? "good" : "bad") + '">' + (V.verify.ok ? "intact" : "broken") + "</b><span>audit hash chain</span></div></div>";
    h += '<div class="grid2" style="margin-top:16px"><div class="card"><h2>Jobs by kind</h2><table class="t"><tbody>' + Object.keys(V.kinds).map(function (k) { return '<tr><td class="num">' + k + '</td><td class="r num">' + V.kinds[k] + "</td><td>" + esc({ "metrics.pull": "Monday: runs of each live automation", "volume.check": "Monday: volume of each planned step in Xero or Deputy", "ship.verify": "check a shipped scenario exists and is on", "report.issue": "email a new version of the report, once", notify: "email the client" }[k] || "") + "</td></tr>"; }).join("") + '</tbody></table><h2 style="margin-top:16px">Incidents</h2>' +
      V.incidents.map(function (e) { return '<div class="inc ' + e.action.split(".")[1] + '"><span class="num">' + esc(e.at) + "</span> " + (e.action === "job.dead" ? "<b>" + esc(e.detail.kind) + "</b> " + esc(e.target) + " failed four times: <code>" + esc(e.detail.error) + "</code>" : "<b>" + esc(V.users[e.actor].name) + "</b> renewed the token and retried " + esc(e.target) + "; it ran") + "</div>"; }).join("") +
      '<table class="t" style="margin-top:10px"><thead><tr><th>Job</th><th>Key</th><th class="r">Tries</th><th>Status</th></tr></thead><tbody>' + V.jobs.map(function (j) { return '<tr><td class="num">' + j.kind + '</td><td class="num key">' + esc(j.key) + '</td><td class="r num">' + j.attempts + '</td><td><span class="chip on">' + j.status + "</span></td></tr>"; }).join("") + "</tbody></table></div>";
    h += '<div class="card"><h2>Integrations</h2><table class="t"><tbody>' + V.integrations.map(function (i) { return "<tr><td><b>" + esc(i.name) + '</b></td><td><span class="chip">' + i.mode + '</span></td><td class="num key">' + i.env.join(", ") + '</td><td class="r num">' + i.calls + " calls</td></tr>"; }).join("") + '</tbody></table><h2 style="margin-top:16px">Who may do what</h2><table class="t rmx"><thead><tr><th></th>' + M.roles.map(function (r) { return "<th>" + r + "</th>"; }).join("") + "</tr></thead><tbody>" +
      Object.keys(M.actions).map(function (a) { return "<tr><td>" + esc(A[a] || a) + "</td>" + M.actions[a].map(function (v) { return '<td class="' + (v ? "yes" : "dim") + '">' + (v ? "✓" : "·") + "</td>"; }).join("") + "</tr>"; }).join("") + '</tbody></table><h2 style="margin-top:16px">Settings</h2><table class="t"><tbody>' + Object.keys(V.settings).map(function (k) { return "<tr><td>" + k.replace(/_/g, " ") + '</td><td class="r num">' + esc(V.settings[k]) + "</td></tr>"; }).join("") + "</tbody></table></div></div>";
    h += '<div class="card" style="margin-top:16px"><h2>Audit log</h2><p class="sub" style="font-size:12.5px">Every action and every refusal, each entry hashed with the one before it, so an edit anywhere breaks the chain.</p><table class="t audit"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th><th>Hash</th></tr></thead><tbody>' + V.audit.map(function (e) {
      var d = e.detail || {}, txt = d.why || d.external_id || (d.from !== undefined ? d.from + " → " + d.to : "") || d.error || (d.moves ? d.moves.map(function (m) { return m.step + " " + m.from + "→" + m.to; }).join(", ") : "") || d.replan || d.kind || "";
      return '<tr class="' + (e.action === "refused" ? "no" : "") + '"><td class="num">' + esc(e.at) + "</td><td>" + esc(V.users[e.actor] ? V.users[e.actor].name : "Service") + '</td><td class="num">' + esc(e.action) + '</td><td class="num">' + esc(e.target) + "</td><td>" + esc(txt) + '</td><td class="num key">' + e.hash.slice(0, 10) + "</td></tr>";
    }).join("") + "</tbody></table></div>";
    $("#view").innerHTML = h;
  }

  /* ------------------------------------------------------------ routing and events */
  function render() {
    var parts = ((location.hash.slice(1) || "map").split("?")[0]).split("/");
    var v = parts[0] === "step" ? "map" : parts[0];
    S.view = ["map", "matrix", "roadmap", "report", "sources", "settings", "evals", "delivery", "admin"].indexOf(v) >= 0 ? v : "map";
    if (parts[0] === "step" && parts[1] && render.hash !== location.hash) S.step = parts[1];
    render.hash = location.hash;
    chrome();
    $("#status").style.display = S.view === "delivery" || S.view === "admin" ? "none" : "";
    ({ map: renderMap, matrix: renderMatrix, roadmap: renderRoadmap, report: renderReport, sources: renderSources, settings: renderSettings, evals: renderEvals, delivery: renderDelivery, admin: renderAdmin })[S.view]();
    drawer();
  }
  window.addEventListener("hashchange", function () { render(); window.scrollTo(0, 0); });
  window.addEventListener("resize", function () { if (S.view === "map") wires(); });
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-user],[data-act],[data-step],[data-src]");
    if (!t) return;
    if (t.dataset.user) { S.user = t.dataset.user; toast("Now viewing as " + name(S.user) + ", " + D.people[S.user].title + "."); return render(); }
    if (t.dataset.src && !t.dataset.act) { S.src = t.dataset.src; return render(); }
    var act = t.dataset.act;
    if (t.dataset.step && !act) { S.step = t.dataset.step; if (S.view !== "map") drawer(); else render(); return; }
    if (act === "close") { S.step = null; if (location.hash.indexOf("#step/") === 0) history.replaceState(null, "", "#map"); return render(); }
    if (act === "print") return window.print();
    if (act === "publish") {
      if (W.blockers(S.A.steps).length) return toast("Settle the open items first.");
      S.published = { by: S.user }; S.log.push({ who: S.user, what: "published the report" }); toast("Published. Rita can read it now."); return render();
    }
    var s = S.step && step(S.step); if (!s) return;
    if (act === "use-source") return edit(s.id, "evidence", { source: t.dataset.src, line: +t.dataset.line }, "Linked " + s.id + " to " + t.dataset.src + " line " + (+t.dataset.line + 1) + ".");
    if (act === "set-num") {
      var k = t.dataset.k, v = t.dataset.v ? +t.dataset.v : +$("#in-" + k).value;
      if (!(v > 0 && v <= 100000)) return toast("Enter a positive number.");
      return edit(s.id, k, { value: v, by: S.user }, "Set " + k + " of " + s.id + " to " + v + (client() ? ", confirmed by Halden." : ", as your assumption."));
    }
    if (act === "confirm") {
      if (!client()) return toast("Only the client can confirm their own numbers.");
      (S.edits[s.id] = S.edits[s.id] || {}).volume = { value: s.volume, by: S.user };
      return edit(s.id, "minutes", { value: s.minutes, by: S.user }, "Rita confirmed the numbers for " + s.id + ".");
    }
    if (act === "override") {
      var why = $("#ovr-why").value.trim();
      if (why.split(/\s+/).length < 4) return toast("Say why in a sentence; it goes into the report.");
      return edit(s.id, "override", { pick: $("#ovr-pick").value, why: why }, s.id + " now: " + D.picks[$("#ovr-pick").value].label + ".");
    }
    if (act === "clear-override") { delete S.edits[s.id].override; recompute(); return render(); }
    if (act === "exclude") return edit(s.id, "exclude", !(S.edits[s.id] || {}).exclude, ((S.edits[s.id] || {}).exclude ? "Brought back " : "Left out ") + s.id + ".");
  });
  document.addEventListener("change", function (e) {
    var k = e.target.dataset.set; if (!k) return;
    var v = +e.target.value; if (!(v > 0)) return toast("Enter a positive number.");
    if (client()) return toast("Only the consultant changes the rubric.");
    S.settings[k] = v; S.log.push({ who: S.user, what: "set " + k.replace(/_/g, " ") + " to " + v }); recompute();
    toast("Rubric updated: everything recomputed." + (S.published ? " The published report was withdrawn." : "")); S.published = null; render();
  });
  document.addEventListener("keydown", function (e) {
    if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.key === "Escape" && S.step) { S.step = null; render(); }
    var ids = S.A.steps.map(function (s) { return s.id; }), i = ids.indexOf(S.step);
    if ((e.key === "j" || e.key === "k") && S.view === "map") { S.step = ids[Math.max(0, Math.min(ids.length - 1, i + (e.key === "j" ? 1 : -1)))] || ids[0]; render(); }
  });
  // Links can open a state: ?as=rita, ?prep=settled (the consultant has fixed the sources and Rita has confirmed her numbers)
  var qs = {}; (location.hash.split("?")[1] || "").split("&").forEach(function (kv) { var p = kv.split("="); if (p[0]) qs[p[0]] = p[1] || "1"; });
  recompute();
  if (qs.prep === "settled" || qs.prep === "published") {
    S.edits = { "S-03": { evidence: { source: "SOP-1", line: 4 } }, "S-07": { volume: { value: 60, by: "alex" } } };
    ["S-02", "S-04", "S-05", "S-11", "S-12"].forEach(function (id) { var c = D.checked.filter(function (x) { return x.id === id; })[0]; S.edits[id] = { volume: { value: c.volume, by: "rita" }, minutes: { value: c.minutes, by: "rita" } }; });
    recompute();
    if (qs.prep === "published") S.published = { by: "alex" };
  }
  if (qs.as && D.people[qs.as]) S.user = qs.as;
  render();
})();
