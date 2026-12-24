"""The delivery service: shipping, weekly measurements, flags with who gave the number, re-plan and report v2."""
import pytest

from waypoint.platform.adapters import Mock
from waypoint.platform.auth import Forbidden
from waypoint.platform.store import Store
from waypoint.service import ENV, Service, T0, at, demo_run, svc_payload


@pytest.fixture(scope="module")
def demo():
    return demo_run()


def fresh():
    clock = [float(T0)]
    svc = Service(Store(clock=lambda: clock[0]), {k: Mock(k) for k in ENV})

    def until(ts):
        while clock[0] < ts:
            svc.jobs.run_due()
            clock[0] += 60
        svc.jobs.run_due()
    return svc, clock, until


def test_a_step_counts_as_live_only_after_the_platform_confirms_it(demo):
    assert {b["step"]: b["status"] for b in demo.benefits()} == {"S-01": "live", "S-06": "live", "S-11": "live"}
    svc, _, until = fresh()
    svc.adapters["Make"].responses["get"] = lambda id: {"id": id, "active": False}
    svc.ship("noor", "S-06", "make-1")
    until(T0 + 600)
    assert svc.s.get("live", "S-06")["_status"] == "checking"
    assert svc.jobs.list("dead")[0]["kind"] == "ship.verify"   # switched off: no retries, straight to the error queue
    with pytest.raises(ValueError):
        svc.ship("noor", "S-04", "x")   # left as it is in the report


def test_only_the_builder_ships(demo):
    whys = [e["detail"]["why"] for e in demo.audit.entries(limit=500) if e["action"] == "refused" and e["target"] == "step.ship"]
    assert whys and "Rita" in whys[0]


def test_measured_savings_are_set_against_the_published_business_case(demo):
    b = {x["step"]: x for x in demo.benefits()}
    assert b["S-06"]["measured_month"] / b["S-06"]["forecast_month"] > 0.85
    assert b["S-01"]["measured_month"] / b["S-01"]["forecast_month"] < 0.75   # the agent hands scanned PDFs to a person
    assert b["S-11"]["forecast_month"] == 1.6   # forecast stays the published one, not the re-measured one


def test_a_number_is_flagged_with_who_gave_it_after_two_weeks(demo):
    flags = {f["id"]: f for f in demo.s.list("flags")}
    assert set(flags) == {"S-01:exceptions", "S-07:volume", "S-11:volume"}
    assert "Alex Morgan's assumption" in flags["S-07:volume"]["text"] and "Xero" in flags["S-07:volume"]["text"]
    assert "confirmed by Rita Ames" in flags["S-11:volume"]["text"]
    assert flags["S-07:volume"]["week"] == "2026-12-21"   # the second week off, not the first
    assert "S-06:volume" not in flags and "S-10:volume" not in flags   # within tolerance


def test_weekly_jobs_are_idempotent():
    svc, clock, until = fresh()
    clock[0] = at(12, 14, 7)
    svc.weekly()
    svc.weekly()
    assert len(svc.jobs.list(limit=50)) == 4   # one count per planned countable step, once


def test_replan_needs_the_consultant_then_the_client(demo):
    rp = demo.s.list("replans")[0]
    assert rp["_status"] == "approved" and rp["sent_by"] == "alex" and rp["approved_by"] == "rita"
    assert {"step": "S-07", "from": 3, "to": 2} in rp["moves"]
    whys = [e["detail"]["why"] for e in demo.audit.entries(limit=500) if e["action"] == "refused" and e["target"] == "replan.approve"]
    assert any("not been sent" in w for w in whys) and any("Noor" in w for w in whys)


def test_report_v2_is_issued_once_after_a_timeout(demo):
    assert [r["version"] for r in demo.reports] == [1, 2]
    assert demo.reports[1]["roadmap"]["sprints"][1] == ["S-03", "S-07", "S-10"]
    sends = [c for c in demo.adapters["Email"].calls if c["subject"].endswith("version 2")]
    assert len(sends) == 2   # the timeout, then the retry
    assert demo._issue({"version": 2, "replan": "RP-1"})["duplicate"] is True


def test_a_failed_integration_waits_for_an_admin(demo):
    inc = [e for e in demo.audit.entries(limit=500) if e["action"] in ("job.dead", "job.retry")]
    assert {e["action"] for e in inc} == {"job.dead", "job.retry"}
    assert demo.jobs.counts() == {"done": demo.jobs.counts()["done"]}
    svc, _, _ = fresh()
    with pytest.raises(Forbidden):
        svc.error_action("alex", 1, "retry")


def test_settings_and_audit_chain(demo):
    assert demo.s.setting("report_to") == "ops@halden.example"
    assert demo.audit.verify()["ok"]
    svc, _, _ = fresh()
    with pytest.raises(Forbidden):
        svc.update_setting("rita", "tolerance", 0.9)


def test_payload_is_deterministic():
    assert svc_payload() == svc_payload()


def test_api(demo):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    from fastapi.testclient import TestClient
    from waypoint.api import make_app
    svc, _, until = fresh()
    c = TestClient(make_app(svc, dev=True))   # X-User is accepted only in dev mode
    assert c.post("/api/steps/S-06/ship", json={"external_id": "make-9"}, headers={"X-User": "rita"}).status_code == 403
    assert c.post("/api/steps/S-06/ship", json={"external_id": "make-9"}, headers={"X-User": "noor"}).status_code == 202
    assert c.post("/api/worker/run", headers={"X-User": "noor"}).status_code == 200
    assert c.get("/api/benefits", headers={"X-User": "rita"}).json()[0]["status"] == "live"
    assert c.post("/api/measure", headers={"X-User": "noor"}).status_code == 403
    assert c.post("/api/measure", headers={"X-User": "alex"}).status_code == 202
    assert c.post("/api/replans/RP-9/approve", headers={"X-User": "rita"}).status_code == 404
    assert c.get("/api/flags", headers={"X-User": "nobody"}).status_code == 403
    assert c.get("/api/audit", headers={"X-User": "ivy"}).json()["verify"]["ok"]
    assert c.get("/readyz").json()["ok"]
