import json
from pathlib import Path

import pytest

from waypoint import audit, evals
from waypoint.data import SETTINGS
from waypoint.engagement import Engagement, EngagementError


def steps(**edits):
    return {s["id"]: s for s in audit.build(edits=edits or None)["steps"]}


def test_quotes_must_be_in_the_sources():
    assert audit.find({"source": "SOP-2", "quote": "matched to invoices in Xero by hand"}) == {"source": "SOP-2", "line": 3}
    assert audit.find({"source": "SOP-1", "quote": "Pricing is automatic in HubSpot"}) is None
    assert audit.find({"source": "SOP-1", "quote": "the price sheet"}) is None   # too short to be evidence
    assert audit.find({"source": "NOPE", "quote": "Quote requests arrive in the sales inbox"}) is None


def test_numbers_need_a_source_and_a_suggestion_is_offered():
    s = steps()["S-07"]
    assert not s["confirmed"]["volume"] and s["volume_suggest"]["value"] == 60
    assert steps()["S-01"]["confirmed"] == {"volume": True, "minutes": True}


def test_sources_override_model_labels():
    s = steps()
    assert s["S-10"]["decision"] == "judgement"
    assert {"money", "sensitive"} <= set(s["S-08"]["flags"]) and s["S-08"]["score"]["risk"] == "high"


def test_scoring_and_picks():
    s = steps()
    assert s["S-06"]["score"]["pick"] == "workflow" and s["S-06"]["score"]["fit"] == 100
    assert s["S-01"]["score"]["pick"] == "agent"
    assert s["S-04"]["score"]["pick"] == "leave"        # under the minimum hours
    assert s["S-13"]["score"]["pick"] == "leave"        # supplier portal has no API
    sc = s["S-06"]["score"]
    assert sc["hours"] == 14.0 and sc["value"] == round(14 * 0.9 * 12 * SETTINGS["loaded_rate"])
    assert sc["payback"] == round(sc["build"] / ((sc["value"] - sc["run"]) / 12), 1)


def test_roadmap_respects_capacity_dependencies_and_blocks():
    a = audit.build(edits={"S-03": {"evidence": {"source": "SOP-1", "line": 4}}})
    where = {sid: k for k, sp in enumerate(a["roadmap"]["sprints"]) for sid in sp}
    assert where["S-01"] < where["S-03"]                     # pricing waits for intake
    assert all(u <= SETTINGS["sprint_days"] for u in a["roadmap"]["used"])
    assert "S-07" not in where and "S-06b" not in where      # blocked or duplicate
    assert "S-04" not in where and "S-13" not in where       # left as they are


def test_settings_change_scores():
    low = audit.score(steps()["S-06"], dict(SETTINGS, loaded_rate=20))["value"]
    assert low < steps()["S-06"]["score"]["value"]


def test_engagement_flow_and_roles():
    e = Engagement()
    with pytest.raises(EngagementError):
        e.publish("alex")
    with pytest.raises(EngagementError):
        e.override("S-09", "workflow", "because", "alex")
    with pytest.raises(EngagementError):
        e.set_number("S-09", "minutes", -3, "alex")
    with pytest.raises(EngagementError):
        e.use_source("S-03", "SOP-1", 99, "alex")
    e.use_source("S-03", "SOP-1", 4, "alex")
    e.set_number("S-07", "volume", 60, "alex")
    assert any(p["level"] == "assumption" for p in e._step("S-07")["problems"])
    for sid in ("S-02", "S-04", "S-05", "S-11", "S-12"):
        e.confirm(sid, "rita")
    e.override("S-09", "assist", "Joy wants to approve every swap during the first month.", "alex")
    assert e._step("S-09")["score"]["pick"] == "assist"
    assert e.publish("alex")
    e.exclude("S-12", "alex")
    assert e.published is None


def test_schema_matches_recorded_output():
    root = Path(__file__).parent.parent / "waypoint"
    schema = json.loads((root / "schema.json").read_text())
    rec = json.loads((root / "recorded.json").read_text())
    req = set(schema["properties"]["steps"]["items"]["required"])
    assert all(req <= set(s) for s in rec["steps"])


def test_evals_pass():
    r = evals.run()
    assert r["ok"], json.dumps(r)
