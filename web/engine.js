/* Ranges, planner and process simulation in the browser: the same arithmetic, in the same order, as
   waypoint/ranges.py, planner.py and flow.py. tests/test_parity.py runs both and compares every number. */
var WaypointEngine = (function () {
  "use strict";
  var PEOPLE, PICKS, C, LEVEL = { low: 0, medium: 1, high: 2 }, BUILT = ["workflow", "agent", "assist"], NODES = 400000;
  function init(D) { PEOPLE = D.people; PICKS = D.picks; C = D.engine; }
  function round(x) {   // Python's round(): half to even
    var r = Math.round(x);
    if (Math.abs(x % 1) === 0.5) r = 2 * Math.round(x / 2);
    return r;
  }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function assign(a, b) { var o = {}, k; for (k in a) o[k] = a[k]; for (k in b) o[k] = b[k]; return o; }
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function sum(xs) { var t = 0; for (var i = 0; i < xs.length; i++) t += xs[i]; return t; }
  function byId(steps) { var m = {}; steps.forEach(function (s) { m[s.id] = s; }); return m; }
  function placedAt(sprints) { var m = {}; sprints.forEach(function (sp, k) { sp.forEach(function (id) { m[id] = k; }); }); return m; }

  /* ---------------------------------------------------------------- ranges.py */
  function Rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function triangular(u, lo, mode, hi) {
    if (hi <= lo) return mode;
    if (u < (mode - lo) / (hi - lo)) return lo + Math.sqrt(u * (hi - lo) * (mode - lo));
    return hi - Math.sqrt((1 - u) * (hi - lo) * (hi - mode));
  }
  function ownRange(s, kind) { return s.range && s.range[kind]; }
  function basis(s, kind) {
    var c = s.confirmed[kind];
    if (c === true) return s.hedged && s.hedged[kind] ? "hedged" : "quoted";
    if (!c) return "estimate";
    return !PEOPLE[c] ? "measured" : PEOPLE[c].role === "client" ? "client" : "assumed";
  }
  function span(s, kind) {
    var v = s[kind], own = ownRange(s, kind);
    if (own) return [Math.min(own[0], v), v, Math.max(own[1], v)];
    var r = C.spread[basis(s, kind)];
    return [v * r[0], v, v * r[1]];
  }
  function assumptions(steps) {
    var out = [], by = {};
    steps.forEach(function (s) {
      ["volume", "minutes"].forEach(function (kind) {
        var ref = s.confirmed[kind] === true && !ownRange(s, kind) ? s[kind + "_source"] : null;
        var key = ref ? kind + ":" + ref.source + ":" + ref.line + ":" + s[kind] : kind + ":" + s.id;
        if (by[key]) return by[key].steps.push(s.id);
        var r = span(s, kind);
        by[key] = { key: key, kind: kind, steps: [s.id], lo: r[0], value: r[1], hi: r[2], basis: ownRange(s, kind) ? "range" : basis(s, kind) };
        out.push(by[key]);
      });
    });
    return out;
  }
  function net(s, sprint, horizon, st, o) {
    var P = PICKS[s.score.pick], v = o.volume === undefined ? s.volume : o.volume, m = o.minutes === undefined ? s.minutes : o.minutes;
    var months = Math.max(0, horizon - (sprint + 1) - (o.slip || 0));
    var gain = v * m / 60 * (o.share === undefined ? P.share : o.share) * (o.rate === undefined ? st.loaded_rate : o.rate);
    var run = (P.run_year || 0) / 12 + (P.run_per_item || 0) * v;
    return (gain - run) * months - s.score.days * (o.overrun === undefined ? 1 : o.overrun) * st.day_rate;
  }
  function simulate(steps, sprints, st, horizon) {
    var by = byId(steps), plan = [], draws = C.draws;
    sprints.forEach(function (sp, k) { sp.forEach(function (id) { plan.push([by[id], k]); }); });
    if (!plan.length) return { p10: 0, p50: 0, p90: 0, mean: 0, positive: 0, hist: [] };
    var A = assumptions(plan.map(function (p) { return p[0]; })), where = {};
    A.forEach(function (a, i) { a.steps.forEach(function (id) { where[id + a.kind] = i; }); });
    var r = Rng(C.seed), nets = [], ahead = 0;
    for (var n = 0; n < draws; n++) {
      var rate = st.loaded_rate * triangular(r(), C.rate[0], 1, C.rate[1]), late = r(), share = {}, over = {};
      BUILT.forEach(function (p) {
        var P = PICKS[p];
        share[p] = triangular(r(), P.share_range[0], P.share, P.share_range[1]);
        over[p] = triangular(late, P.days_range[0], 1, P.days_range[1]);
      });
      var x = A.map(function (a) { return triangular(r(), a.lo, a.value, a.hi); }), slip = [0, 0, 0], total = 0;
      plan.forEach(function (p) {
        var extra = p[0].score.days * (over[p[0].score.pick] - 1) / st.sprint_days;
        for (var j = p[1]; j < 3; j++) slip[j] += extra;
      });
      plan.forEach(function (p) {
        var s = p[0], k = s.score.pick;
        total += net(s, p[1], horizon, st, { volume: x[where[s.id + "volume"]], minutes: x[where[s.id + "minutes"]], share: share[k], rate: rate, overrun: over[k], slip: Math.max(0, slip[p[1]]) });
      });
      if (total > 0) ahead++;
      nets.push(total);
    }
    var mean = sum(nets) / draws;
    nets.sort(function (a, b) { return a - b; });
    var q = function (f) { return round(nets[Math.trunc(f * (draws - 1))]); };
    var lo = nets[0], hi = nets[draws - 1], bins = 24, width = (hi - lo) / bins || 1, counts = [];
    for (var i = 0; i < bins; i++) counts.push(0);
    nets.forEach(function (v) { counts[Math.min(bins - 1, Math.trunc((v - lo) / width))]++; });
    return { p10: q(0.1), p50: q(0.5), p90: q(0.9), mean: round(mean), positive: round(ahead * 100 / draws),
             hist: counts.map(function (c, j) { return { from: round(lo + j * width), n: c }; }) };
  }
  function sensitivity(steps, sprints, st, horizon) {
    var by = byId(steps), at = placedAt(sprints), rows = [];
    function row(key, kind, ids, lo, value, hi, bs, f, even) {
      var a = f(lo), b = f(hi), inPlan = ids.some(function (i) { return has(at, i); }), low = Math.min(a, b), high = Math.max(a, b);
      rows.push({ key: key, kind: kind, steps: ids, lo: lo, value: value, hi: hi, basis: bs, low: round(low), mid: round(f(value)), high: round(high),
                  swing: inPlan ? round(high - low) : Math.max(0, round(high)), breakeven: even === undefined ? null : even,
                  flips: kind === "volume" || kind === "minutes" ? low < 0 && high > 0 : false, in_plan: inPlan });
    }
    assumptions(candidates(steps)).forEach(function (a) {
      var S = a.steps.map(function (i) { return by[i]; }), planned = S.filter(function (s) { return has(at, s.id); });
      if (!planned.length) planned = S;
      var f = function (x) { return sum(planned.map(function (s) { var o = {}; o[a.kind] = x; return net(s, has(at, s.id) ? at[s.id] : 0, horizon, st, o); })); };
      var zero = f(0), full = f(a.value);
      row(a.key, a.kind, a.steps, a.lo, a.value, a.hi, a.basis, f, zero < full ? round(a.value * zero / (zero - full) * 10) / 10 : null);
    });
    var plan = [];
    sprints.forEach(function (sp, k) { sp.forEach(function (id) { plan.push([by[id], k]); }); });
    var total = function (S, o) { return sum(S.map(function (p) { return net(p[0], p[1], horizon, st, typeof o === "function" ? o(p[0]) : o); })); };
    BUILT.forEach(function (p) {
      var S = plan.filter(function (x) { return x[0].score.pick === p; });
      if (S.length) row("share:" + p, "share", S.map(function (x) { return x[0].id; }), PICKS[p].share_range[0], PICKS[p].share, PICKS[p].share_range[1], "design", function (x) { return total(S, { share: x }); });
    });
    if (plan.length) {
      var ids = plan.map(function (p) { return p[0].id; });
      row("rate", "rate", ids, st.loaded_rate * C.rate[0], st.loaded_rate, st.loaded_rate * C.rate[1], "assumed", function (x) { return total(plan, { rate: x }); });
      row("overrun", "overrun", ids, 0, 0.5, 1, "design", function (u) { return total(plan, function (s) { return { overrun: PICKS[s.score.pick].days_range[u] }; }); });
    }
    return rows.sort(function (a, b) { return b.swing - a.swing || cmp(a.key, b.key); });
  }

  /* ---------------------------------------------------------------- planner.py */
  function scenario(given, st) { return assign(assign(C.scenario, { sprint_days: st.sprint_days }), given || {}); }
  function candidates(steps) {
    return steps.filter(function (s) { return s.score.pick !== "leave" && !s.excluded && !s.problems.some(function (p) { return p.level === "block"; }); });
  }
  function economics(s, st, stance) {
    var sc = s.score;
    if (stance === "expected") return { value: sc.value, run: sc.run, days: sc.days };
    var P = PICKS[sc.pick], a = span(s, "volume"), b = span(s, "minutes"), v = (a[0] + a[1]) / 2, m = (b[0] + b[1]) / 2, share = (P.share_range[0] + P.share) / 2;
    return { value: round(v * m / 60 * share * 12 * st.loaded_rate), run: (P.run_year || 0) + round((P.run_per_item || 0) * v * 12), days: Math.ceil(sc.days * (1 + P.days_range[1])) / 2 };
  }
  function solve(steps, st, sc) {
    var pool = candidates(steps), ids = byId(pool), items = [];
    pool.forEach(function (s) {
      var pin = sc.pins[s.id];
      if (pin === "out" || (LEVEL[s.score.risk] > LEVEL[sc.max_risk] && pin === undefined)) return;
      var e = economics(s, st, sc.stance), cost = round(e.days * st.day_rate);
      var worth = [0, 1, 2].map(function (k) { return (e.value - e.run) * (sc.horizon - k - 1) - cost * 12; });
      var at = typeof pin === "number" ? [pin] : [0, 1, 2].slice(sc.from);
      if (pin === undefined && worth[at[0]] <= 0) return;
      items.push({ id: s.id, lane: s.lane, days: e.days, cost: cost, worth: worth, value: e.value, run: e.run, at: at, must: pin !== undefined, after: (s.after || []).filter(function (d) { return ids[d]; }) });
    });
    items.sort(function (a, b) { return (a.must ? 0 : 1) - (b.must ? 0 : 1) || b.worth[b.at[0]] / b.days - a.worth[a.at[0]] / a.days || cmp(a.id, b.id); });
    var linked = {};
    items.forEach(function (i) { linked[i.id] = {}; i.after.forEach(function (d) { linked[i.id][d] = 1; }); });
    var cap = sc.sprint_days, limit = sc.team_limit, n = items.length, best = null, bestAt = {}, count = 0, at = {}, placed = [], used = [0, 0, 0], teams = {};
    function bound(i, days, money) {
      var total = 0;
      for (; i < n; i++) {
        var it = items[i], w = it.worth[it.at[0]], f = 1;
        if (it.must) { total += w; continue; }
        if (it.days > days) f = days / it.days;
        if (money !== null && it.cost * f > money) f = money / it.cost;
        total += w * f;
        days -= it.days * f;
        if (money !== null) money -= it.cost * f;
        if (f < 1) break;
      }
      return total;
    }
    function go(i, money, worth) {
      if (++count > NODES) return;
      if (i === n) { if (best === null || worth > best) { best = worth; bestAt = assign(at, {}); } return; }
      if (best !== null && worth + bound(i, cap * 3 - used[0] - used[1] - used[2], money) < best + 0.999) return;
      var it = items[i];
      it.at.forEach(function (k) {
        if (used[k] + it.days > cap || (money !== null && it.cost > money)) return;
        var team = it.lane + "|" + k;
        if (limit !== null && (teams[team] || 0) >= limit) return;
        if (placed.some(function (d) { return (linked[it.id][d] && at[d] >= k) || (linked[d][it.id] && at[d] <= k); })) return;
        at[it.id] = k; placed.push(it.id); used[k] += it.days; teams[team] = (teams[team] || 0) + 1;
        go(i + 1, money === null ? null : money - it.cost, worth + it.worth[k]);
        teams[team]--; used[k] -= it.days; placed.pop(); delete at[it.id];
      });
      if (!it.must) go(i + 1, money, worth);
    }
    go(0, sc.budget, 0);
    if (best === null) return { feasible: false, sprints: [[], [], []], used: [0, 0, 0], cost: 0, net: 0, value: 0, run: 0, hours: 0, exact: count <= NODES };
    return totals(steps, items.filter(function (i) { return has(bestAt, i.id); }), bestAt, best, count <= NODES);
  }
  function totals(steps, chosen, at, worth, exact) {
    var by = byId(steps), pick = function (f) { return sum(chosen.map(f)); };
    return { feasible: true, sprints: [0, 1, 2].map(function (k) { return chosen.filter(function (i) { return at[i.id] === k; }).map(function (i) { return i.id; }); }),
             used: [0, 1, 2].map(function (k) { return sum(chosen.filter(function (i) { return at[i.id] === k; }).map(function (i) { return i.days; })); }),
             cost: pick(function (i) { return i.cost; }), net: round(worth / 12), value: pick(function (i) { return i.value; }), run: pick(function (i) { return i.run; }),
             hours: round(pick(function (i) { return round(by[i.id].score.saved * 10); })) / 10, exact: exact };
  }
  function evaluate(steps, sprints, st, sc) {
    var by = byId(steps), at = placedAt(sprints), worth = 0, chosen = [];
    sprints.forEach(function (sp, k) {
      sp.forEach(function (id) {
        var e = economics(by[id], st, sc.stance), cost = round(e.days * st.day_rate);
        worth += (e.value - e.run) * (sc.horizon - k - 1) - cost * 12;
        chosen.push({ id: id, days: e.days, cost: cost, value: e.value, run: e.run });
      });
    });
    return totals(steps, chosen, at, worth, true);
  }
  function pinned(sc, id, v) { var p = {}; p[id] = v; return assign(sc, { pins: assign(sc.pins, p) }); }
  function explain(steps, st, sc, plan) {
    var planned = placedAt(plan.sprints), out = [];
    candidates(steps).forEach(function (s) {
      if (has(planned, s.id)) return;
      var e = economics(s, st, sc.stance), cost = round(e.days * st.day_rate);
      var alone = round(((e.value - e.run) * (sc.horizon - sc.from - 1) - cost * 12) / 12), row = { step: s.id, alone: alone, cost: cost, loss: null, displaces: [] };
      if (sc.pins[s.id] === "out") row.why = "out";
      else if (LEVEL[s.score.risk] > LEVEL[sc.max_risk]) row.why = "risk";
      else if (alone <= 0) { row.why = "return"; row.months = e.value > e.run ? Math.ceil(cost * 12 / (e.value - e.run)) + 1 : null; }
      else {
        var forced = solve(steps, st, pinned(sc, s.id, "in"));
        row.why = forced.feasible ? "room" : "fit";
        if (forced.feasible) {
          var now = placedAt(forced.sprints);
          row.loss = plan.net - forced.net;
          row.displaces = Object.keys(planned).filter(function (i) { return !has(now, i); }).sort();
        }
      }
      out.push(row);
    });
    return out.sort(function (a, b) { return b.alone - a.alone || cmp(a.step, b.step); });
  }
  function relax(steps, st, sc, plan) {
    var moves = [];
    if (sc.budget !== null) moves.push(["budget", 5000, assign(sc, { budget: sc.budget + 5000 })]);
    moves.push(["sprint_days", 2, assign(sc, { sprint_days: sc.sprint_days + 2 })]);
    if (sc.team_limit !== null) moves.push(["team_limit", 1, assign(sc, { team_limit: sc.team_limit + 1 })]);
    if (sc.max_risk !== "high") { var up = sc.max_risk === "low" ? "medium" : "high"; moves.push(["max_risk", up, assign(sc, { max_risk: up })]); }
    return moves.map(function (m) { return { limit: m[0], by: m[1], adds: solve(steps, st, m[2]).net - plan.net }; });
  }
  function frontier(steps, st, sc) {
    var top = solve(steps, st, assign(sc, { budget: null })).cost, out = [], points = 9;
    for (var i = 0; i < points; i++) {
      var b = round(top * i / (points - 1)), p = solve(steps, st, assign(sc, { budget: b }));
      out.push({ budget: b, cost: p.cost, net: p.net, steps: sum(p.sprints.map(function (x) { return x.length; })) });
    }
    return out;
  }
  function plan(steps, st, given) {
    var sc = scenario(given, st), p = solve(steps, st, sc);
    p.scenario = sc;
    p.left_out = p.feasible ? explain(steps, st, sc, p) : [];
    p.relax = p.feasible ? relax(steps, st, sc, p) : [];
    p.frontier = p.feasible ? frontier(steps, st, sc) : [];
    return p;
  }

  /* ---------------------------------------------------------------- flow.py */
  function personMinutes(s, built) {
    var k = s.score.pick;
    if (!built || k === "leave") return [1, 1];
    var left = 1 - PICKS[k].share;
    return k === "assist" ? [1, left] : [left, 1];
  }
  function streams(steps) {
    var live = steps.filter(function (s) { return !s.excluded; }), ids = byId(live), group = {}, before = {};
    live.forEach(function (s) { before[s.id] = has(C.arrivals, s.id) ? [] : (s.after || []).filter(function (d) { return ids[d]; }); group[s.id] = s.id; });
    live.forEach(function () {
      live.forEach(function (s) { before[s.id].forEach(function (d) { var g = group[s.id] < group[d] ? group[s.id] : group[d]; group[s.id] = group[d] = g; }); });
    });
    var names = {};
    live.forEach(function (s) { names[group[s.id]] = 1; });
    return Object.keys(names).sort().map(function (g) {
      var S = live.filter(function (s) { return group[s.id] === g; });
      return { id: g, steps: S, cases: Math.max.apply(null, S.map(function (s) { return s.volume; })), before: before, batch: C.arrivals[g] || "spread" };
    });
  }
  function Heap() {
    var h = [];
    function less(a, b) { return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]); }
    return {
      push: function (x) { var i = h.push(x) - 1; while (i > 0) { var p = (i - 1) >> 1; if (!less(h[i], h[p])) break; var t = h[i]; h[i] = h[p]; h[p] = t; i = p; } },
      pop: function () {
        var top = h[0], last = h.pop();
        if (h.length) {
          h[0] = last;
          for (var i = 0; ;) {
            var l = 2 * i + 1, r = l + 1, m = i;
            if (l < h.length && less(h[l], h[m])) m = l;
            if (r < h.length && less(h[r], h[m])) m = r;
            if (m === i) break;
            var t = h[i]; h[i] = h[m]; h[m] = t; i = m;
          }
        }
        return top;
      },
      size: function () { return h.length; }
    };
  }
  function flow(steps, st, builtIds) {
    var MONTH = C.days * 480, MONTHS = C.months, built = {}, S = streams(steps), lanes = [], hours = {}, load = {}, waits = {}, leads = {}, stops = {}, laneWaits = {};
    (builtIds || []).forEach(function (i) { built[i] = true; });
    steps.forEach(function (s) { if (!s.excluded && lanes.indexOf(s.lane) < 0) lanes.push(s.lane); });
    lanes.forEach(function (n) { hours[n] = (st.staff || {})[n] || C.manual; load[n] = 0; laneWaits[n] = []; });
    S.forEach(function (x) {
      leads[x.id] = []; stops[x.id] = 0;
      x.steps.forEach(function (s) { var p = personMinutes(s, built[s.id]); waits[s.id] = []; load[s.lane] += s.volume * p[0] * s.minutes * p[1] / 60; });
    });
    for (var r = 0; r < C.runs; r++) {
      var rng = Rng(C.flow_seed + r), heap = Heap(), seq = 0, free = {}, cases = [];
      lanes.forEach(function (n) { free[n] = 0; });
      S.forEach(function (x) {
        var real = Math.max(1, round(x.cases * MONTHS)), n = Math.min(real, C.cases);
        for (var i = 0; i < n; i++) {
          var u = rng(), t = x.batch === "monthly" ? Math.floor(i * MONTHS / n) * MONTH : x.batch === "weekly" ? Math.trunc(u * MONTHS * 4) * MONTH / 4 : (i + u) * MONTHS * MONTH / n;
          var c = { st: x, stands: real / n, t: t, left: {}, end: t, todo: 0, steps: {}, ids: [], month: Math.trunc(t / MONTH) };
          x.steps.forEach(function (s) {
            var here = rng() < s.volume / x.cases, person = rng(), size = 0.5 + rng();
            if (here) { c.steps[s.id] = [s, person, size]; c.ids.push(s.id); }
          });
          c.todo = c.ids.length;
          c.ids.forEach(function (id) { c.left[id] = x.before[id].filter(function (d) { return c.steps[d]; }).length; });
          cases.push(c);
          c.ids.forEach(function (id) { if (c.left[id] === 0) heap.push([t, seq++, cases.length - 1, id]); });
        }
      });
      while (heap.size()) {
        var ev = heap.pop(), now = ev[0], cs = cases[ev[2]], sid = ev[3], step = cs.steps[sid][0], pm = personMinutes(step, built[sid]), counted = cs.month >= 1, end = now;
        if (cs.steps[sid][1] < pm[0]) {
          var lane = step.lane, start = Math.max(now, free[lane]);
          end = free[lane] = start + step.minutes * pm[1] * cs.steps[sid][2] * (MONTH / 60) / hours[lane] * cs.stands;
          if (counted) { waits[sid].push(start - now); laneWaits[lane].push(start - now); stops[cs.st.id]++; }
        } else if (counted) waits[sid].push(0);
        cs.end = Math.max(cs.end, end);
        if (--cs.todo === 0 && counted) leads[cs.st.id].push(cs.end - cs.t);
        for (var j = 0; j < cs.ids.length; j++) {
          var nx = cs.ids[j];
          if (cs.st.before[nx].indexOf(sid) >= 0 && --cs.left[nx] === 0) heap.push([Math.max(cs.end, end), seq++, ev[2], nx]);
        }
      }
    }
    function q(xs, f) { if (!xs.length) return 0; xs = xs.slice().sort(function (a, b) { return a - b; }); return round(xs[Math.trunc(f * (xs.length - 1))] / 48) / 10; }
    var roles = lanes.map(function (n) { return { role: n, hours: hours[n], load: round(load[n] * 10) / 10, use: round(load[n] * 100 / hours[n]), wait: q(laneWaits[n], 0.5), wait90: q(laneWaits[n], 0.9) }; });
    var top = null, by = {};
    roles.forEach(function (x) { if (!top || x.use > top.use) top = x; });
    Object.keys(waits).forEach(function (k) { by[k] = { wait: q(waits[k], 0.5), wait90: q(waits[k], 0.9) }; });
    return { roles: roles, bottleneck: top ? top.role : null, steps: by,
             streams: S.map(function (x) { return { id: x.id, steps: x.steps.map(function (s) { return s.id; }), lead: q(leads[x.id], 0.5), lead90: q(leads[x.id], 0.9), stops: round(stops[x.id] * 10 / Math.max(1, leads[x.id].length)) / 10 }; }) };
  }
  function stages(steps, st, sprints) {
    var built = [], out = [flow(steps, st, [])];
    sprints.forEach(function (sp) { built = built.concat(sp); out.push(flow(steps, st, built)); });
    return out;
  }
  return { init: init, span: span, basis: basis, assumptions: assumptions, simulate: simulate, sensitivity: sensitivity, scenario: scenario, candidates: candidates, economics: economics,
           solve: solve, plan: plan, evaluate: evaluate, stages: stages };
})();
if (typeof module !== "undefined") module.exports = WaypointEngine;
