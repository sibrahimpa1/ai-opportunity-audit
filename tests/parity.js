// node tests/parity.js in.json out.json: web/scoring.js and web/engine.js on the scenarios tests/test_parity.py writes.
const fs = require("fs");
const W = require("../web/scoring.js");
const E = require("../web/engine.js");
const B = require("../web/blueprint.js");
const [cin, cout] = process.argv.slice(2);
const { D, checked, scenarios } = JSON.parse(fs.readFileSync(cin, "utf8"));
W.init(D);
E.init(D);
B.init(D);
fs.writeFileSync(cout, JSON.stringify(scenarios.map((sc) => {
  const r = W.build(checked, sc.edits, sc.settings);
  const out = { steps: r.steps.map((s) => ({ id: s.id, score: s.score, problems: s.problems, excluded: !!s.excluded })), roadmap: r.roadmap, blockers: W.blockers(r.steps) };
  out.blueprints = r.steps.map((s) => B.build(s, r.steps, sc.settings));
  if (sc.plan) {
    const p = E.plan(r.steps, sc.settings, sc.plan), full = E.scenario(sc.plan, sc.settings);
    out.engine = { plan: p, evaluated: E.evaluate(r.steps, r.roadmap.sprints, sc.settings, full), risk: E.simulate(r.steps, p.sprints, sc.settings, full.horizon),
                   sensitivity: E.sensitivity(r.steps, p.sprints, sc.settings, full.horizon), stages: E.stages(r.steps, sc.settings, p.sprints) };
  }
  return out;
})));
