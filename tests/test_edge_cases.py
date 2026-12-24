"""Results that used to come out wrong, and work that used to be lost."""
import json
import shutil
import subprocess
import time
from pathlib import Path

import pytest

from waypoint import audit, flow, planner
from waypoint.data import SETTINGS, SOURCES
from waypoint.engagement import Engagement, EngagementError
from waypoint.platform.adapters import Mock
from waypoint.platform.store import Conflict, Store
from waypoint.service import ENV, WEEKS, Service, T0, at, monday, published_engagement

WEEK = 7 * 86400


def service(now=float(T0)):
    clock = [now]
    svc = Service(Store(clock=lambda: clock[0]), {k: Mock(k) for k in ENV})
    for name in ("Make", "Claude agent"):
        svc.adapters[name].responses["get"] = lambda id: {"id": id, "active": True}
    return svc, clock


def source(monkeypatch, *lines):
    monkeypatch.setitem(SOURCES, "T-1", {"title": "Interview: Test", "kind": "Interview", "lines": list(lines)})


def proposed(**changes):
    return dict(json.loads(json.dumps(next(s for s in audit.RECORDED["steps"] if s["id"] == "S-13"))), **changes)


# ---------------------------------------------------------------- numbers read from the sources
def test_minutes_in_a_quote_are_not_a_monthly_volume():
    s = proposed(volume=12, volume_quote={"source": "INT-1", "quote": "We get about 85 quote requests a month and each one takes the coordinator around 12 minutes"})
    out = audit.check(s, [s])
    assert out["confirmed"]["volume"] is False and any(p["level"] == "estimate" for p in out["problems"])


def test_the_end_of_a_number_is_not_that_number():
    s = proposed(volume=5, volume_quote={"source": "INT-1", "quote": "5 quote requests a month"})
    assert audit.check(s, [s])["confirmed"]["volume"] is False


def test_the_suggested_minutes_are_the_minutes():
    s = proposed(name="Find cover for sick calls", minutes=99, minutes_quote=None)
    assert audit.suggest_number(s, "minutes")["value"] == 20
    assert audit.suggest_number(s, "volume")["value"] == 45


def test_thousands_and_decimals_are_read_whole(monkeypatch):
    source(monkeypatch, "Dana: We ship around 1,200 parcels a month, 2.5 minutes each.")
    v, m = {"source": "T-1", "quote": "around 1,200 parcels a month"}, {"source": "T-1", "quote": "parcels a month, 2.5 minutes each"}
    s = proposed(volume=1200, volume_quote=v, minutes=2.5, minutes_quote=m)
    assert audit.check(s, [s])["confirmed"] == {"volume": True, "minutes": True}
    s = proposed(volume=1200.0, volume_quote=v)
    assert audit.check(s, [s])["confirmed"]["volume"] is True
    s = proposed(volume=200, volume_quote={"source": "T-1", "quote": "200 parcels a month"})
    assert audit.check(s, [s])["confirmed"]["volume"] is False


def test_a_quote_in_another_script_is_found(monkeypatch):
    source(monkeypatch, "Дана: Мы получаем 40 заявок в месяц от клиентов")
    assert audit.find({"source": "T-1", "quote": "получаем 40 заявок в месяц"}) == {"source": "T-1", "line": 0}


def test_an_incomplete_map_is_refused_not_a_crash():
    for change in ({"volume_quote": {"source": "INT-1", "quote": None}}, {"name": None}, {"evidence": "SOP-1"}, {"flags": None}, {"after": None}):
        m = json.loads(json.dumps(audit.RECORDED))
        m["steps"][0].update(change)
        with pytest.raises(EngagementError):
            Engagement(recorded=m)


def test_fit_stays_out_of_100_whatever_the_weights_add_up_to():
    s = audit.build()["steps"][5]
    assert 0 <= audit.fit(s, {"decision": 100, "inputs": 100, "systems": 100, "volume": 100}) <= 100
    assert audit.fit(s, {"decision": 0, "inputs": 0, "systems": 0, "volume": 0}) == 0


# ---------------------------------------------------------------- the plan in use
def test_a_plan_that_stopped_fitting_cannot_be_published():
    e = published_engagement()
    e.adopt({"budget": 5000, "pins": {"S-06": "in"}}, "alex")
    e.publish("alex")
    e.set_setting("day_rate", 5000, "alex")   # the fixed step now costs three times the budget
    with pytest.raises(EngagementError, match="no longer fits"):
        e.publish("alex")
    assert e.published is None


def test_very_high_volumes_do_not_stop_the_simulation():
    steps = audit.build(edits={k: {"volume": {"value": 100000, "by": "rita"}} for k in ("S-01", "S-09", "S-08")})["steps"]
    t = time.time()
    got = flow.run(steps, SETTINGS)
    assert time.time() - t < 8
    assert next(r for r in got["roles"] if r["role"] == "Scheduler")["use"] > 1000


# ---------------------------------------------------------------- delivery
def test_one_automation_cannot_be_counted_for_two_steps():
    svc, _ = service()
    svc.ship("noor", "S-01", "agent-1")
    with pytest.raises(ValueError, match="S-01"):
        svc.ship("noor", "S-11", "agent-1")


def measure(svc, sid, monthly, first, weeks):
    for i in range(weeks):
        svc._compare(sid, monthly, monday(first + i * WEEK), "Xero")


def test_a_volume_back_to_normal_stops_overriding_the_report():
    svc, clock = service()
    measure(svc, "S-07", 141, T0, 2)
    assert svc.step("S-07")["volume"] == 141 and svc.s.get("flags", "S-07:volume")["_status"] == "open"
    measure(svc, "S-07", 62, T0 + 2 * WEEK, 2)
    assert svc.step("S-07")["volume"] == 60 and svc.s.get("flags", "S-07:volume")["_status"] == "closed"


def test_the_flag_shows_the_latest_measurement():
    svc, _ = service()
    measure(svc, "S-07", 141, T0, 2)
    measure(svc, "S-07", 200, T0 + 2 * WEEK, 2)
    f = svc.s.get("flags", "S-07:volume")
    assert f["measured"] == 200 and "200" in f["text"]


def test_a_replan_leaves_live_steps_and_closed_sprints_alone():
    svc, clock = service()
    for sid, x in (("S-01", "agent-1"), ("S-06", "make-1")):
        svc.ship("noor", sid, x)
    svc.jobs.run_due()
    clock[0] = T0 + 35 * 86400   # the second sprint has begun; the timesheet step never shipped
    measure(svc, "S-07", 400, clock[0] - WEEK, 2)
    rp = svc.s.list("replans")[-1]
    assert set(rp["to"]["sprints"][0]) == {"S-01", "S-06"}
    assert "S-07" in rp["to"]["sprints"][1]
    moved = {m["step"]: (m["from"], m["to"]) for m in rp["moves"]}
    assert moved["S-11"][0] == 1 and moved["S-11"][1] > 1   # named in the moves the client approves


def test_a_new_order_inside_a_sprint_is_not_a_replan():
    svc, _ = service()
    cur = svc.current()
    svc.s.put("reports", "v1", dict(svc.reports[0], roadmap=dict(cur, sprints=[list(reversed(x)) for x in cur["sprints"]])))
    svc._replan(monday(T0))
    assert svc.s.list("replans") == []


def replan(svc, pid, to, status="sent"):
    svc.s.put("replans", pid, {"id": pid, "from": svc.current(), "to": to, "moves": [], "sent_by": "alex", "approved_by": None}, status=status)


def moved(roadmap, sid, k):
    return dict(roadmap, sprints=[[x for x in sp if x != sid] + ([sid] if i == k else []) for i, sp in enumerate(roadmap["sprints"])])


def test_a_replan_that_moves_a_step_shipped_since_cannot_be_approved():
    svc, _ = service()
    replan(svc, "RP-1", moved(svc.current(), "S-06", 2))
    svc.ship("noor", "S-06", "make-1")
    with pytest.raises(Conflict, match="S-06"):
        svc.approve_replan("rita", "RP-1")
    assert svc.s.get("replans", "RP-1")["_status"] == "superseded"


def test_a_late_email_does_not_put_an_old_plan_back():
    svc, clock = service()
    first, second = moved(svc.current(), "S-07", 1), moved(svc.current(), "S-07", 0)
    svc.adapters["Email"].fail_next(1, ConnectionError("timed out"))
    replan(svc, "RP-1", first)
    svc.approve_replan("rita", "RP-1")
    svc.jobs.run_due()            # RP-1's report fails and waits for a retry
    replan(svc, "RP-2", second)
    svc.approve_replan("rita", "RP-2")
    svc.jobs.run_due()
    clock[0] += 3600
    svc.jobs.run_due()
    assert svc.reports[-1]["roadmap"] == second and [r.get("replan") for r in svc.reports] == [None, "RP-2"]


def test_a_live_step_stays_in_a_plan_even_when_it_is_no_longer_worth_building():
    svc, _ = service()
    svc.ship("noor", "S-11", "agent-9")
    svc.s.put("measured", "S-11", {"step": "S-11", "volume": 2, "since": monday(T0)})   # now under the minimum hours
    rp = svc.propose_scenario("alex", {"budget": 12000})
    assert "S-11" in rp["to"]["sprints"][0] and "S-11" not in {m["step"] for m in rp["moves"]}


def test_measurements_keep_counting_after_500_weeks_of_rows():
    svc, clock = service()
    svc.ship("noor", "S-06", "make-1")
    svc.jobs.run_due()
    with svc.s.tx():
        for i in range(510):
            clock[0] += 1
            svc.s.put("weeks", f"S-06:{i}", {"step": "S-06", "week": monday(T0 + i * WEEK), "saved": 9.0 if i > 507 else 1.0})
    assert next(b for b in svc.benefits() if b["step"] == "S-06")["measured_month"] == round(9 * WEEKS, 1)


# ---------------------------------------------------------------- requests that used to end in a server error
def test_odd_requests_get_an_answer_not_a_crash():
    pytest.importorskip("httpx")
    from fastapi.testclient import TestClient
    from waypoint.api import make_app
    svc, _ = service()
    c = TestClient(make_app(svc, dev=True), raise_server_exceptions=False)
    as_ = lambda u: {"X-User": u}  # noqa: E731
    for body in ({"max_risk": []}, {"max_risk": {}}, {"stance": []}, {"horizon": []}, {"from": []}, {"pins": {"S-06": []}}, {"budget": 10 ** 400}, {"sprint_days": 10 ** 400}):
        r = c.post("/api/scenarios", content=json.dumps(body), headers=as_("alex"))
        assert r.status_code == 422, (body, r.status_code)
    assert c.post(f"/api/errors/{2 ** 70}/retry", headers=as_("ivy")).status_code == 404
    assert c.put("/api/settings/tolerance", content=json.dumps({"value": 10 ** 400}), headers=as_("ivy")).status_code == 409


def test_the_csv_opens_with_its_accents_in_a_spreadsheet():
    svc, _ = service()
    assert svc.csv().startswith("\ufeff") and svc.csv().encode("utf-8")[:3] == b"\xef\xbb\xbf"


def test_the_page_handles_a_very_high_volume_quickly():
    if not shutil.which("node"):
        pytest.skip("needs node")
    root = Path(__file__).parent.parent
    js = ("global.window={};const W=require('%s/web/scoring.js'),E=require('%s/web/engine.js');const t=Date.now();const D=JSON.parse(require('fs').readFileSync(0,'utf8'));W.init(D);E.init(D);"
          "const e={};['S-01','S-09','S-08'].forEach(k=>e[k]={volume:{value:100000,by:'rita'}});const A=W.build(D.checked,e,D.settings);E.stages(A.steps,D.settings,A.roadmap.sprints);console.log(Date.now()-t)") % (root, root)
    from waypoint.sitebuild import payload
    r = subprocess.run(["node", "-e", js], input=json.dumps(payload()), capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    assert int(r.stdout) < 6000


def test_planner_refuses_values_it_cannot_compare():
    with pytest.raises(planner.BadScenario):
        planner.scenario({"max_risk": []}, SETTINGS)
