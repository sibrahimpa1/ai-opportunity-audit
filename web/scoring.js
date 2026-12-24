/* Browser copy of the parts of waypoint/audit.py that rerun when someone edits the audit:
   applying edits, scoring, picks and the roadmap. tests/test_parity.py requires the same
   results as Python for the same edits and settings. */
var WaypointScoring = (function () {
  "use strict";
  var PEOPLE, PICKS, TOOLS;
  var RISK = { money: "moves or decides money", sensitive: "touches sensitive data", customer_facing: "goes to customers", urgent: "is time-critical" };
  function init(D) { PEOPLE = D.people; PICKS = D.picks; TOOLS = D.tools; }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function pyRound(x) {   // Python's round() to an integer: half to even
    var r = Math.round(x);
    if (Math.abs(x % 1) === 0.5) r = 2 * Math.round(x / 2);
    return r;
  }
  function f1(x) { return (Math.round(x * 10) / 10).toFixed(1); }
  function risk(s) {
    var f = s.flags, has = function (k) { return f.indexOf(k) >= 0; };
    if (has("money") && (has("sensitive") || s.decision !== "rule")) return "high";
    if (has("money") || has("sensitive") || f.length >= 2) return (!has("money") || s.decision === "rule") ? "medium" : "high";
    return f.length ? "medium" : "low";
  }
  function fit(s, w) {
    var d = { rule: 1, extract: 0.7, judgement: 0 }[s.decision], i = { structured: 1, semi: 0.6, unstructured: 0.4 }[s.inputs];
    var apis = s.systems.map(function (t) { return TOOLS[t].api; });
    var sy = apis.every(Boolean) ? 1 : apis.some(Boolean) ? 0.5 : 0, v = s.volume;
    var vo = v >= 100 ? 1 : v >= 50 ? 0.7 : v >= 20 ? 0.4 : 0.1;
    var got = w.decision * d + w.inputs * i + w.systems * sy + w.volume * vo, of = w.decision + w.inputs + w.systems + w.volume;
    return of === 100 ? pyRound(got) : of ? pyRound(got * 100 / of) : 0;
  }
  function pick(s, st) {
    var hours = s.volume * s.minutes / 60, r = risk(s), apis = s.systems.map(function (t) { return TOOLS[t].api; });
    if (hours < st.min_hours) return ["leave", "Only " + f1(hours) + " hours a month: not worth building."];
    if (!apis.every(Boolean) && s.decision === "rule" && hours < 20) {
      var missing = s.systems.filter(function (t) { return !TOOLS[t].api; });
      return ["leave", missing.join(", ") + " " + (missing.length === 1 ? "has" : "have") + " no API; screen-scraping would be brittle for " + pyRound(hours) + " hours a month."];
    }
    if (s.decision === "judgement") return ["assist", "A person must decide: it's a judgement call."];
    if (r === "high") return ["assist", "A person must decide: it " + s.flags.slice().sort().filter(function (f) { return RISK[f]; }).map(function (f) { return RISK[f]; }).join(" and ") + "."];
    if (s.inputs === "unstructured" || s.decision === "extract") return ["agent", "Unstructured input: Claude reads it and a person reviews before anything is written."];
    return ["workflow", "Rule-based with structured data and APIs on both ends."];
  }
  function score(s, st) {
    var pw = s.override || pick(s, st), p = pw[0], P = PICKS[p];
    var hours = s.volume * s.minutes / 60, saved = hours * P.share, value = pyRound(saved * 12 * st.loaded_rate);
    var days = p === "leave" ? 0 : P.base_days + Math.max(0, s.systems.length - 1), build = days * st.day_rate;
    var run = (P.run_year || 0) + pyRound((P.run_per_item || 0) * s.volume * 12), net = value - run;
    return { pick: p, why: pw[1], hours: pyRound(hours * 10) / 10, saved: pyRound(saved * 10) / 10, value: value, days: days, build: build, run: run,
             payback: net > 0 && build ? pyRound(build * 120 / net) / 10 : null, fit: fit(s, st.weights), risk: risk(s), priority: build ? pyRound(net * 100 / build) / 100 : 0 };
  }
  function blockedStep(s) { return s.problems.some(function (p) { return p.level === "block"; }); }
  function roadmap(steps, st) {
    var todo = steps.filter(function (s) { return s.score.pick !== "leave" && !s.excluded && !blockedStep(s); });
    var eff = {}; todo.forEach(function (s) { eff[s.id] = s.score.priority; });
    for (var n = 0; n < todo.length; n++) todo.forEach(function (s) { (s.after || []).forEach(function (d) { if (d in eff && eff[d] < eff[s.id]) eff[d] = eff[s.id]; }); });
    todo.sort(function (a, b) {
      if (eff[b.id] !== eff[a.id]) return eff[b.id] - eff[a.id];
      var ad = (a.after || []).length ? 1 : 0, bd = (b.after || []).length ? 1 : 0;
      if (ad !== bd) return ad - bd;
      return a.id < b.id ? -1 : 1;
    });
    var placed = {}, sprints = [[], [], []], used = [0, 0, 0], ids = {}, byId = {};
    todo.forEach(function (s) { ids[s.id] = 1; });
    steps.forEach(function (s) { byId[s.id] = s; });
    for (var r = 0; r < todo.length; r++) {
      todo.forEach(function (s) {
        if (s.id in placed) return;
        var deps = (s.after || []).filter(function (d) { return ids[d]; });
        if (deps.some(function (d) { return !(d in placed); })) return;
        var start = Math.min(2, Math.max.apply(null, deps.map(function (d) { return placed[d] + (byId[d].score.days ? 1 : 0); }).concat([0])));
        for (var k = start; k < 3; k++) {
          if (used[k] + s.score.days <= st.sprint_days) { placed[s.id] = k; used[k] += s.score.days; sprints[k].push(s.id); return; }
        }
        placed[s.id] = 3;
      });
    }
    var later = todo.filter(function (s) { return placed[s.id] === 3 || !(s.id in placed); }).map(function (s) { return s.id; });
    return { sprints: sprints, used: used, later: later };
  }
  // checked: the steps as audit.check() returned them (no edits). Mirrors audit.build().
  function build(checked, edits, st) {
    var steps = checked.map(function (c0) {
      var s = clone(c0), e = (edits || {})[s.id] || {}, orig = { volume: c0.volume, minutes: c0.minutes };
      if (e.evidence) {
        s.source = { source: e.evidence.source, line: e.evidence.line };
        s.problems = s.problems.filter(function (p) { return p.text.indexOf("The quoted evidence") !== 0; });
      }
      ["volume", "minutes"].forEach(function (k) {
        if (!e[k]) return;
        s[k] = e[k].value; s.confirmed[k] = e[k].by;
        var unit = k === "volume" ? "a month" : "minutes";
        s.problems = s.problems.filter(function (p) { return !(p.text.indexOf("The " + k + " quote") === 0 || p.text.indexOf(orig[k] + " " + unit) === 0); });
        if (PEOPLE[e[k].by] && PEOPLE[e[k].by].role !== "client") s.problems.push({ level: "assumption", text: s[k] + " " + unit + ": " + PEOPLE[e[k].by].name + "'s estimate, shown as an assumption in the report." });
      });
      if (e.range) s.range = e.range;
      if (e.override) s.override = [e.override.pick, e.override.why];
      if (s.duplicate_of || e.exclude) s.excluded = true;
      s.score = score(s, st);
      return s;
    });
    return { steps: steps, roadmap: roadmap(steps, st) };
  }
  function blockers(steps) {
    var out = [];
    steps.forEach(function (s) { if (s.excluded) return; s.problems.forEach(function (p) { if (p.level === "block" || p.level === "estimate") out.push({ step: s.id, text: p.text }); }); });
    return out;
  }
  return { init: init, build: build, score: score, blockers: blockers, risk: risk };
})();
if (typeof module !== "undefined") module.exports = WaypointScoring;
