"""The demo page recomputes the audit in the browser after every edit. Same edits, same answers."""
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

from waypoint import audit, blueprint, flow, planner, ranges
from waypoint.data import CLIENT, PEOPLE, PICKS, SETTINGS, SOURCES, TOOLS
from waypoint.sitebuild import checked, constants, engine

HERE = Path(__file__).parent


def scenarios():
    s = [{"edits": {}, "settings": SETTINGS}]
    s.append({"edits": {"S-03": {"evidence": {"source": "SOP-1", "line": 4}}, "S-07": {"volume": {"value": 60, "by": "alex"}}}, "settings": SETTINGS})
    s.append({"edits": {"S-02": {"volume": {"value": 30, "by": "rita"}, "minutes": {"value": 8, "by": "rita"}},
                        "S-09": {"override": {"pick": "assist", "why": "Joy approves every swap at first."}}, "S-06": {"exclude": True}}, "settings": SETTINGS})
    for rate in (20, 55):
        for days in (8, 12, 20):
            for mh in (2, 4, 10):
                s.append({"edits": {"S-03": {"evidence": {"source": "SOP-1", "line": 4}}, "S-12": {"minutes": {"value": 3, "by": "rita"}}},
                          "settings": dict(SETTINGS, loaded_rate=rate, sprint_days=days, min_hours=mh)})
    s.append({"edits": {"S-13": {"volume": {"value": 80, "by": "rita"}}, "S-04": {"volume": {"value": 70, "by": "alex"}}},
              "settings": dict(SETTINGS, weights={"decision": 40, "inputs": 20, "systems": 20, "volume": 20})})
    s.append({"edits": {}, "settings": dict(SETTINGS, weights={"decision": 90, "inputs": 35, "systems": 5, "volume": 60})})
    s.append({"edits": {}, "settings": dict(SETTINGS, weights={"decision": 0, "inputs": 0, "systems": 0, "volume": 0})})
    s.append({"edits": {"S-09": {"volume": {"value": 30000, "by": "rita"}}, "S-01": {"volume": {"value": 1200, "by": "alex"}}}, "settings": SETTINGS, "plan": {}})
    # recommendations changed by hand, a system without an API, and a step whose predecessor is left out
    s.append({"edits": {"S-13": {"override": {"pick": "workflow", "why": "The portal is being replaced."}}, "S-12": {"override": {"pick": "agent", "why": "Photos of the forms are fine."}},
                        "S-08": {"override": {"pick": "workflow", "why": "Finance checks each one anyway."}}, "S-01": {"exclude": True},
                        "S-04": {"minutes": {"value": 47.5, "by": "rita"}, "volume": {"value": 33.3, "by": "rita"}}}, "settings": SETTINGS})
    return s + planning()


SETTLED = {"S-03": {"evidence": {"source": "SOP-1", "line": 4}}, "S-07": {"volume": {"value": 60, "by": "alex"}},
           "S-02": {"volume": {"value": 30, "by": "rita"}, "minutes": {"value": 8, "by": "rita"}}}


def planning():
    """Scenarios for the planner, the ranges and the process simulation, with awkward limits on purpose."""
    given = [{}, {"horizon": 12}, {"horizon": 36, "team_limit": None}, {"budget": 7300, "sprint_days": 7}, {"stance": "cautious"}, {"stance": "cautious", "horizon": 36, "budget": 21000},
             {"max_risk": "medium"}, {"max_risk": "low", "horizon": 36}, {"pins": {"S-06": "out", "S-08": 0, "S-05": "in"}, "team_limit": 1}, {"from": 1, "pins": {"S-06": 0}},
             {"sprint_days": 3, "pins": {"S-09": "in"}}, {"budget": 0}]
    out = [{"edits": SETTLED, "settings": SETTINGS, "plan": g} for g in given]
    odd = dict(SETTINGS, loaded_rate=41.5, day_rate=715.25, sprint_days=11, staff=dict(SETTINGS["staff"], Finance=31, Coordinator=52))
    out.append({"edits": dict(SETTLED, **{"S-09": {"range": {"volume": [90, 400]}}, "S-06": {"range": {"minutes": [2, 6]}}, "S-01": {"exclude": True}}), "settings": odd, "plan": {"horizon": 24, "budget": 19000}})
    out.append({"edits": {"S-07": {"volume": {"value": 141, "by": "alex"}}, "S-04": {"volume": {"value": 70, "by": "alex"}}}, "settings": odd, "plan": {"stance": "cautious"}})
    out.append({"edits": {"S-07": {"volume": {"value": 141, "by": "measured"}}, "S-11": {"volume": {"value": 50, "by": "measured"}}}, "settings": SETTINGS, "plan": {}})
    return out


def built(s, steps, settings):
    try:
        return json.loads(json.dumps(blueprint.build(s, steps, settings)))
    except blueprint.NotBuildable:
        return None


def test_browser_scoring_matches_python():
    if not shutil.which("node"):
        pytest.skip("needs node")
    sc = scenarios()
    with tempfile.TemporaryDirectory() as tmp:
        cin, cout = Path(tmp) / "in.json", Path(tmp) / "out.json"
        cin.write_text(json.dumps({"D": {"people": PEOPLE, "picks": PICKS, "tools": TOOLS, "engine": engine(), "blueprint": constants(), "client": CLIENT, "sources": SOURCES}, "checked": checked(), "scenarios": sc}))
        run = subprocess.run(["node", str(HERE / "parity.js"), str(cin), str(cout)], capture_output=True, text=True)
        assert run.returncode == 0, run.stderr
        got = json.loads(cout.read_text())
    for scen, js in zip(sc, got):
        py = audit.build(audit.RECORDED, scen["settings"], scen["edits"])
        for a, b in zip(py["steps"], js["steps"]):
            want = dict(a["score"], why=a["score"]["why"])
            assert b["score"] == want, (scen, a["id"], b["score"], want)
            assert b["problems"] == a["problems"], (a["id"], b["problems"], a["problems"])
            assert b["excluded"] == bool(a.get("excluded"))
        assert js["roadmap"] == py["roadmap"], (scen, js["roadmap"], py["roadmap"])
        assert js["blockers"] == audit.blockers(py)
        for s, got_plan in zip(py["steps"], js["blueprints"]):
            assert got_plan == built(s, py["steps"], scen["settings"]), (scen, s["id"])
        if scen.get("plan") is None:
            continue
        st, S = scen["settings"], py["steps"]
        full, p = planner.scenario(scen["plan"], st), planner.plan(S, st, scen["plan"])
        want = {"plan": p, "evaluated": planner.evaluate(S, py["roadmap"]["sprints"], st, full), "risk": ranges.simulate(S, p["sprints"], st, full["horizon"]),
                "sensitivity": ranges.sensitivity(S, p["sprints"], st, full["horizon"]), "stages": flow.stages(S, st, p["sprints"])}
        for part, value in want.items():
            assert js["engine"][part] == json.loads(json.dumps(value)), (part, scen["plan"])
