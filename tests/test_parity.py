"""The demo page recomputes the audit in the browser after every edit. Same edits, same answers."""
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

from waypoint import audit
from waypoint.data import PEOPLE, PICKS, SETTINGS, TOOLS
from waypoint.sitebuild import checked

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
    return s


def test_browser_scoring_matches_python():
    if not shutil.which("node"):
        pytest.skip("needs node")
    sc = scenarios()
    with tempfile.TemporaryDirectory() as tmp:
        cin, cout = Path(tmp) / "in.json", Path(tmp) / "out.json"
        cin.write_text(json.dumps({"D": {"people": PEOPLE, "picks": PICKS, "tools": TOOLS}, "checked": checked(), "scenarios": sc}))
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
