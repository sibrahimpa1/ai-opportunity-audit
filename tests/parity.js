// node tests/parity.js in.json out.json: web/scoring.js on the scenarios tests/test_parity.py writes.
const fs = require("fs");
const W = require("../web/scoring.js");
const [cin, cout] = process.argv.slice(2);
const { D, checked, scenarios } = JSON.parse(fs.readFileSync(cin, "utf8"));
W.init(D);
fs.writeFileSync(cout, JSON.stringify(scenarios.map((sc) => {
  const r = W.build(checked, sc.edits, sc.settings);
  return { steps: r.steps.map((s) => ({ id: s.id, score: s.score, problems: s.problems, excluded: !!s.excluded })), roadmap: r.roadmap, blockers: W.blockers(r.steps) };
})));
