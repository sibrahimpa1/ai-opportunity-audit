"""Each test here is a way in, or a way to lose work, that used to be open."""
import json
import re
import sqlite3
import threading

import pytest

from waypoint import audit, sitebuild
from waypoint.engagement import Engagement, EngagementError
from waypoint.platform.adapters import Mock
from waypoint.platform.audit import Audit
from waypoint.platform.auth import Unauthenticated, sign, verify
from waypoint.platform.jobs import Jobs, NotDead, Worker
from waypoint.platform.logs import redact
from waypoint.platform.store import Conflict, Store
from waypoint.service import ENV, Service, T0, at, monday

SECRET = "s" * 40


def service(store=None, now=float(T0)):
    clock = [now]
    return Service(store or Store(clock=lambda: clock[0]), {k: Mock(k) for k in ENV}), clock


def with_replan(svc, status="sent"):
    r = svc.current()
    svc.s.put("replans", "RP-1", {"id": "RP-1", "from": r, "to": r, "moves": [], "sent_by": "alex", "approved_by": None}, status=status)


# ---------------------------------------------------------------- who is calling
def test_a_token_names_one_user_and_expires():
    t = sign(SECRET, "rita", hours=1, now=1000)
    assert verify(SECRET, t, now=2000) == "rita"
    for bad in (t.replace("rita", "alex"), t[:-1] + ("0" if t[-1] != "0" else "1"), t.replace(".4600.", ".9999."), "", "a.b", None):
        with pytest.raises(Unauthenticated):
            verify(SECRET, bad, now=2000)
    with pytest.raises(Unauthenticated):
        verify(SECRET, t, now=4601)
    with pytest.raises(Unauthenticated):
        verify("x" * 40, t, now=2000)
    with pytest.raises(ValueError):
        sign("short", "rita")


@pytest.fixture
def api():
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from waypoint.api import make_app
    svc, clock = service()
    c = TestClient(make_app(svc, secret=SECRET), raise_server_exceptions=False)
    return svc, c, lambda u: {"Authorization": "Bearer " + sign(SECRET, u, now=clock[0])}


def test_a_user_header_alone_opens_nothing(api):
    _, c, _ = api
    assert c.get("/api/benefits").status_code == 401
    assert c.get("/api/benefits", headers={"X-User": "ivy"}).status_code == 401
    assert c.put("/api/settings/report_to", json={"value": "a@b.example"}, headers={"X-User": "ivy"}).status_code == 401
    assert c.get("/docs").status_code == 404 and c.get("/openapi.json").status_code == 404
    assert c.get("/healthz").json() == {"ok": True}   # says nothing about jobs or integrations


def test_the_client_sees_results_but_not_operations(api):
    _, c, as_ = api
    assert c.get("/api/benefits", headers=as_("rita")).status_code == 200
    for path in ("jobs", "errors", "audit", "integrations", "logs"):
        assert c.get("/api/" + path, headers=as_("rita")).status_code == 403, path
    assert c.post("/api/worker/run", headers=as_("rita")).status_code == 403
    assert c.get("/api/logs", headers=as_("alex")).status_code == 403
    assert c.get("/api/logs", headers=as_("ivy")).status_code == 200


def test_requests_are_bounded_and_answers_carry_headers(api):
    _, c, as_ = api
    r = c.post("/api/steps/S-06/ship", content=b'{"external_id":"' + b"a" * 70000 + b'"}', headers=dict(as_("noor"), **{"Content-Type": "application/json"}))
    assert r.status_code == 413
    r = c.post("/api/steps/S-06/ship", content=iter([b"x" * 40000, b"x" * 40000]), headers=as_("noor"))   # chunked, no Content-Length
    assert r.status_code == 413
    assert r.headers["x-content-type-options"] == "nosniff" and "default-src 'none'" in r.headers["content-security-policy"]


def test_errors_dont_leak_internals(api):
    svc, c, as_ = api
    assert c.post("/api/steps/S-99/ship", json={"external_id": "make-1"}, headers=as_("noor")).status_code == 404
    assert c.post("/api/steps/S-06/ship", json={}, headers=as_("noor")).status_code == 422
    assert c.post("/api/errors/42/retry", headers=as_("ivy")).status_code == 404

    def boom():
        raise RuntimeError("/srv/db password=hunter2")
    svc.jobs.run_due = boom
    r = c.post("/api/worker/run", headers=as_("ivy"))
    assert r.status_code == 500 and "hunter2" not in r.text and "Reference" in r.text


@pytest.mark.parametrize("bad", ["../../teams/1", "a b", "x\r\nHost: evil", "", "a" * 81, 7, None])
def test_an_external_id_cant_reach_another_path(bad):
    svc, _ = service()
    with pytest.raises(ValueError):
        svc.ship("noor", "S-06", bad)


@pytest.mark.parametrize("key,bad", [("tolerance", "abc"), ("tolerance", float("nan")), ("tolerance", 0), ("measure_hour", 24), ("measure_hour", True), ("weeks_to_confirm", 0),
                                     ("measure_weekday", "Monday"), ("report_to", "a@b.example\r\nBcc: x@y.example"), ("report_to", "nobody")])
def test_settings_are_checked(key, bad):
    svc, _ = service()
    before = svc.s.setting(key)
    with pytest.raises(ValueError):
        svc.update_setting("ivy", key, bad)
    assert svc.s.setting(key) == before


def test_credentials_never_reach_logs_or_the_error_queue(monkeypatch):
    monkeypatch.setenv("MAKE_API_TOKEN", "tok-very-secret")
    assert redact("GET /x?token=tok-very-secret") == "GET /x?token=[redacted]"
    s = Store(clock=lambda: 0.0)
    j = Jobs(s, Audit(s))

    @j.handler("x")
    def x(p, job):
        raise ConnectionError("401 for tok-very-secret")
    j.enqueue("x", {}, max_attempts=1)
    j.run_due()
    assert "tok-very-secret" not in json.dumps(j.list()) and "[redacted]" in j.list()[0]["last_error"]


# ---------------------------------------------------------------- the engagement
def test_engagement_refuses_what_the_role_or_the_number_doesnt_allow():
    e = Engagement()
    for call in (lambda: e.exclude("S-06", "rita"), lambda: e.set_number("S-09", "minutes", float("nan"), "alex"), lambda: e.set_number("S-09", "minutes", True, "alex"),
                 lambda: e.set_number("S-09", "volume", 5, "mallory"), lambda: e.set_setting("sprint_days", -4, "alex"), lambda: e.set_setting("weights", {}, "alex"),
                 lambda: e.set_setting("loaded_rate", "38", "alex"), lambda: e.use_source("S-99", "SOP-1", 1, "alex"), lambda: e.override("S-09", "agent", "a b c " + "d" * 400, "alex")):
        with pytest.raises(EngagementError):
            call()
    assert e.edits == {} and e.log == []


def test_a_model_map_is_checked_before_it_is_used():
    assert audit.validate_map(audit.RECORDED) == []

    def broken(**change):
        m = json.loads(json.dumps(audit.RECORDED))
        m["steps"][0].update(change)
        return audit.validate_map(m)
    assert "bad id" in broken(id='"><img src=x onerror=alert(1)>')[0]
    assert "tool list" in broken(systems=["Mainframe"])[0]
    assert "circle" in broken(after=["S-03"])[-1]
    assert "positive number" in broken(volume=float("nan"))[0]
    assert "lane" in broken(lane="Nobody")[0]
    m = json.loads(json.dumps(audit.RECORDED))
    m["steps"][0]["systems"] = ["Mainframe"]
    with pytest.raises(EngagementError):
        Engagement(recorded=m)


# ---------------------------------------------------------------- the page
def test_the_page_runs_only_its_own_scripts(tmp_path):
    import base64
    import hashlib
    sitebuild.build(tmp_path / "index.html")
    html = (tmp_path / "index.html").read_text()
    csp = re.search(r'Content-Security-Policy" content="([^"]+)"', html).group(1)
    scripts = re.findall(r"<script>(.*?)</script>", html, re.S)
    assert len(scripts) == 3
    for s in scripts:
        assert "'sha256-" + base64.b64encode(hashlib.sha256(s.encode()).digest()).decode() + "'" in csp
    assert "unsafe-inline" not in csp.split("script-src")[1].split(";")[0]
    assert not re.search(r"\son[a-z]+\s*=\s*[\"']", (sitebuild.WEB / "app.js").read_text())
    assert "</script" not in sitebuild.script_json({"x": "</script><!--"}) and "<!--" not in sitebuild.script_json({"x": "<!--"})


# ---------------------------------------------------------------- crashes, races and replays
def test_a_job_whose_worker_died_is_picked_up_again():
    now = [0.0]
    s = Store(clock=lambda: now[0])
    j, ran = Jobs(s, Audit(s), lease=60), []
    j.handler("x")(lambda p, job: ran.append(job["attempts"]))
    j.enqueue("x", {})
    j._claim()                       # a worker takes it and dies
    assert j.run_due() == []         # still leased
    now[0] = 61
    assert j.run_due()[0]["status"] == "done" and ran == [2]


def test_a_worker_that_lost_its_lease_cant_overwrite_the_outcome():
    now = [0.0]
    s = Store(clock=lambda: now[0])
    j = Jobs(s, Audit(s), lease=60)
    j.handler("x")(lambda p, job: {"by": job["attempts"]})
    j.enqueue("x", {})
    slow = j._claim()
    now[0] = 61
    j.run_due()
    assert j._run(slow)["status"] == "lost"
    assert j.list()[0]["result"] == {"by": 2}


def test_a_job_that_kills_every_worker_ends_in_the_error_queue():
    now = [0.0]
    s = Store(clock=lambda: now[0])
    j = Jobs(s, Audit(s), lease=60)
    j.handler("x")(lambda p, job: None)
    j.enqueue("x", {}, max_attempts=2)
    for _ in range(2):
        j._claim()
        now[0] += 61
    assert j.run_due()[0]["status"] == "dead"


def test_two_processes_never_run_the_same_job(tmp_path):
    path, ran, lock = str(tmp_path / "j.db"), [], threading.Lock()
    a = Jobs(Store(path, clock=lambda: 0.0))
    for i in range(40):
        a.enqueue("x", {"i": i}, key=f"x:{i}")

    def work():
        j = Jobs(Store(path, clock=lambda: 0.0))   # its own connection, as another process would have

        def x(p, job):
            with lock:
                ran.append(p["i"])
        j.handler("x")(x)
        j.run_due()
    ts = [threading.Thread(target=work) for _ in range(4)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(ran) == list(range(40))


def test_a_transaction_is_all_or_nothing():
    s = Store(clock=lambda: 0.0)
    with pytest.raises(RuntimeError):
        with s.tx():
            s.put("a", "1", {})
            Audit(s).record("u", "x")
            raise RuntimeError
    assert s.get("a", "1") is None and Audit(s).entries() == []


def test_reads_from_many_threads_see_their_own_rows():
    s, wrong = Store(clock=lambda: 0.0), []
    for i in range(20):
        s.put("a", str(i), {"i": i})

    def read(i):
        for _ in range(300):
            r = s.get("a", str(i))
            if r is None or r["i"] != i:
                wrong.append(i)
    ts = [threading.Thread(target=read, args=(i,)) for i in range(8)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert wrong == []


def test_an_older_database_is_upgraded_in_place(tmp_path):
    path = str(tmp_path / "old.db")
    from waypoint.platform.store import SCHEMA
    db = sqlite3.connect(path)
    for sql in SCHEMA:
        db.execute(sql)
    db.execute("INSERT INTO schema_version VALUES (?)", (len(SCHEMA),))
    db.execute("INSERT INTO jobs (kind, payload, status, run_after, created_at) VALUES ('x', '{}', 'queued', 0, 0)")
    db.commit()
    db.close()
    for _ in range(2):   # the second open must not apply it again
        s = Store(path, clock=lambda: 1.0)
        s.close()
    j = Jobs(Store(path, clock=lambda: 1.0))
    j.handler("x")(lambda p, job: None)
    assert j.run_due()[0]["status"] == "done"


def test_only_a_failed_job_can_be_retried_or_dropped():
    svc, _ = service()
    j = svc.ship("noor", "S-06", "make-1")
    with pytest.raises(NotDead):
        svc.error_action("ivy", j["id"], "drop")
    with pytest.raises(KeyError):
        svc.error_action("ivy", 999, "retry")
    assert not [e for e in svc.audit.entries() if e["action"].startswith("job.")]


def test_shipping_the_same_scenario_twice_keeps_it_live():
    svc, _ = service()
    svc.ship("noor", "S-06", "make-1")
    svc.jobs.run_due()
    assert svc.ship("noor", "S-06", "make-1")["duplicate"]
    assert svc.s.get("live", "S-06")["_status"] == "live"   # used to fall back to "checking" for good


def test_a_scenario_that_was_off_can_be_shipped_again():
    svc, _ = service()
    on = [False]
    svc.adapters["Make"].responses["get"] = lambda id: {"active": on[0]}
    svc.ship("noor", "S-06", "make-1")
    svc.jobs.run_due()
    on[0] = True
    svc.ship("noor", "S-06", "make-1")
    svc.jobs.run_due()
    assert svc.s.get("live", "S-06")["_status"] == "live"


def test_a_replan_moves_forward_once():
    svc, _ = service()
    with_replan(svc)
    svc.approve_replan("rita", "RP-1")
    for again in (lambda: svc.send_replan("alex", "RP-1"), lambda: svc.approve_replan("rita", "RP-1")):   # sending again used to reopen it
        with pytest.raises(Conflict):
            again()
    svc.jobs.run_due()
    assert [r["version"] for r in svc.reports] == [1, 2]


def test_two_approvals_at_once_issue_one_report():
    svc, _ = service()
    with_replan(svc)
    results = []

    def go():
        try:
            results.append(bool(svc.approve_replan("rita", "RP-1")))
        except Conflict:
            results.append(False)
    ts = [threading.Thread(target=go) for _ in range(6)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    svc.jobs.run_due()
    assert results.count(True) == 1 and len(svc.reports) == 2


def test_a_restart_keeps_reports_and_measured_volumes(tmp_path):
    path = str(tmp_path / "w.db")
    svc, _ = service(Store(path, clock=lambda: float(T0)))
    with_replan(svc)
    svc.approve_replan("rita", "RP-1")
    svc.jobs.run_due()
    svc.s.put("measured", "S-07", {"step": "S-07", "volume": 141, "since": "2026-12-14"})
    svc.s.close()
    again, _ = service(Store(path, clock=lambda: float(T0)))
    assert [r["version"] for r in again.reports] == [1, 2]
    assert again.step("S-07")["volume"] == 141 and again.step("S-07", again.published())["volume"] == 60


def test_the_schedule_runs_once_a_week_and_catches_up():
    svc, clock = service()                       # Monday 08:00: this week's 07:00 has passed
    assert not svc.tick()
    clock[0] = at(12, 14, 6, 59)
    assert not svc.tick()
    clock[0] = at(12, 16, 10)                    # the service was down on Monday
    assert svc.tick() and not svc.tick()
    assert {j["payload"]["week"] for j in svc.jobs.list()} == {"2026-12-14"}
    n = len(svc.jobs.list())
    svc.weekly()                                 # "run now" later that week measures the same week
    assert len(svc.jobs.list()) == n and monday(at(12, 20, 23)) == "2026-12-14"


def test_two_weeks_in_a_row_means_consecutive_weeks():
    svc, _ = service()
    svc._compare("S-07", 140, "2026-12-07", "Xero")
    svc._compare("S-07", 140, "2026-12-21", "Xero")   # the week between is missing
    assert svc.measured == {}
    svc._compare("S-07", 140, "2026-12-14", "Xero")   # it arrives late
    assert svc.measured["S-07"]["volume"] == 140


@pytest.mark.parametrize("log", [{"items": 5, "exceptions": 9}, {"items": -1, "exceptions": 0}, {"items": "many", "exceptions": 0}])
def test_a_run_log_that_doesnt_add_up_is_refused(log):
    svc, _ = service()
    svc.ship("noor", "S-06", "make-1")
    svc.jobs.run_due()
    svc.adapters["Make"].responses["runs"] = lambda **kw: log
    svc.weekly()
    svc.jobs.run_due()
    assert [j["kind"] for j in svc.jobs.list("dead")] == ["metrics.pull"] and svc.s.list("weeks") == []


def test_the_worker_stops_between_jobs_and_survives_a_bad_pass():
    s = Store()
    j, passes = Jobs(s), []

    def tick():
        passes.append(1)
        if len(passes) == 1:
            raise RuntimeError("bad pass")
    ran = threading.Event()
    j.handler("x")(lambda p, job: ran.set())
    j.enqueue("x", {})
    w = Worker(j, tick, every=0.01).start()
    assert ran.wait(3) and w.stop() and not w.alive()
