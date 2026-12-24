"""A blueprint has to be something a builder can start from: a connected flow, a person where one is needed, no secrets."""
import json
import re

import pytest

from waypoint import blueprint
from waypoint.data import SETTINGS, SOURCES
from waypoint.service import Service, published_engagement

E = published_engagement()
STEPS = E.audit()["steps"]
BUILT = {}
for _s in STEPS:
    try:
        BUILT[_s["id"]] = blueprint.build(_s, STEPS, SETTINGS)
    except blueprint.NotBuildable:
        pass


def reach(w, start, cut=()):
    seen, todo = set(), [start]
    while todo:
        n = todo.pop()
        if n in seen or n in cut:
            continue
        seen.add(n)
        todo += [x["node"] for out in w["connections"].get(n, {"main": []})["main"] for x in out]
    return seen


def test_every_planned_step_has_one_and_the_rest_say_why_not():
    planned = {i for sp in E.audit()["roadmap"]["sprints"] for i in sp}
    assert planned <= set(BUILT) and not {"S-04", "S-06b", "S-12", "S-13"} & set(BUILT)
    blocked = Service().e.__class__().audit()["steps"]
    with pytest.raises(blueprint.NotBuildable, match="source"):
        blueprint.build(next(s for s in blocked if s["id"] == "S-03"), blocked, SETTINGS)


@pytest.mark.parametrize("sid", sorted(BUILT))
def test_the_file_is_one_connected_flow(sid):
    w = BUILT[sid]["workflow"]
    names = [n["name"] for n in w["nodes"]]
    assert len(set(names)) == len(names) and len({n["id"] for n in w["nodes"]}) == len(names)
    assert reach(w, "Trigger") == set(names) - {"Read me"}
    assert w["active"] is False
    ends = {n for n in names if n not in w["connections"]} - {"Read me"}
    assert ends and all(n.startswith("Log: ") for n in ends)   # whatever happens to an item, it is logged


@pytest.mark.parametrize("sid", [k for k, b in BUILT.items() if b["pick"] != "workflow"])
def test_nothing_from_claude_is_written_without_a_yes(sid):
    w = BUILT[sid]["workflow"]
    outs = {n["name"] for n in w["nodes"] if n["name"].startswith(("Write to", "Send in"))}
    assert outs and outs <= reach(w, "Trigger")
    assert not outs & reach(w, "Trigger", cut=("Approved?",))
    yes, no = w["connections"]["Approved?"]["main"]
    assert no[0]["node"] == "Log: declined" and yes[0]["node"] in outs


def test_the_file_holds_no_credentials():
    text = json.dumps([b["workflow"] for b in BUILT.values()])
    assert "credentials\"" not in text and not re.search(r"sk-|Bearer |@[a-z]+\.", text)


def test_text_from_a_document_cannot_run_as_an_expression(monkeypatch):
    s = next(s for s in STEPS if s["id"] == "S-01")
    lines = list(SOURCES[s["source"]["source"]]["lines"])
    lines[s["source"]["line"]] = "Copy the area {{ $env.SECRET }} into HubSpot."
    monkeypatch.setitem(SOURCES, s["source"]["source"], dict(SOURCES[s["source"]["source"]], lines=lines))
    call = next(n for n in blueprint.build(s, STEPS, SETTINGS)["workflow"]["nodes"] if n["name"] == "Claude")["parameters"]["jsonBody"]
    assert re.findall(r"\{\{.*?\}\}", call) == ["{{ JSON.stringify('<item>' + JSON.stringify($json) + '</item>') }}"]
    body = json.loads(re.sub(r"\{\{.*?\}\}", '"item"', call[1:]))
    assert "{{ $env.SECRET }}" in body["system"] and body["messages"] == [{"role": "user", "content": "item"}]


def test_the_stop_line_is_where_the_build_pays_for_itself():
    b, s = BUILT["S-03"], next(s for s in STEPS if s["id"] == "S-03")
    per_item = 25 / 60 * 0.9 * SETTINGS["loaded_rate"]
    cost = s["score"]["build"] + 600
    assert b["stop"] * per_item * 24 >= cost > (b["stop"] - 1) * per_item * 24


def test_the_service_gives_the_plan_and_the_file():
    pytest.importorskip("httpx")
    from fastapi.testclient import TestClient
    from waypoint.api import make_app
    svc = Service()
    c, as_ = TestClient(make_app(svc, dev=True), raise_server_exceptions=False), {"X-User": "noor"}
    assert c.get("/api/steps/S-01/blueprint", headers=as_).json()["stop"] == BUILT["S-01"]["stop"]
    r = c.get("/api/steps/S-01/workflow.json", headers=as_)
    assert r.json() == json.loads(json.dumps(BUILT["S-01"]["workflow"])) and 'filename="waypoint-S-01.json"' in r.headers["content-disposition"]
    assert c.get("/api/steps/S-01/blueprint").status_code == 401
    assert c.get("/api/steps/S-99/workflow.json", headers=as_).status_code == 404
    left = c.get("/api/steps/S-04/blueprint", headers=as_)
    assert left.status_code == 409 and "nothing to build" in left.json()["detail"]
    svc.s.put("measured", "S-01", {"step": "S-01", "volume": 300, "since": "2026-12-21"})
    assert c.get("/api/steps/S-01/blueprint", headers=as_).json()["volume"] == 300   # on the measured numbers


@pytest.mark.parametrize("sid", [k for k, b in BUILT.items() if b["pick"] != "workflow"])
def test_an_answer_with_missing_details_goes_to_a_person(sid):
    w = BUILT[sid]["workflow"]
    node = {n["name"]: n for n in w["nodes"]}
    assert "Read the answer" not in reach(w, "Complete?")   # read first, or its list of missing details can't be checked
    assert "answer.missing" in json.dumps(node["Complete?"]["parameters"])
    assert "stop_reason" in json.dumps(node["Read the answer"]["parameters"])   # a cut-off answer is not parsed


@pytest.mark.parametrize("sid", sorted(BUILT))
def test_a_list_is_split_before_repeats_are_skipped(sid):
    w = BUILT[sid]["workflow"]
    reads = [n for n in w["nodes"] if n["name"].startswith("Read from")]
    if reads and any(k in reads[-1]["parameters"]["url"] for k in ("hubapi", "xero", "sheets")):
        assert "Skip repeats" not in reach(w, "Trigger", cut=("One item at a time",))
