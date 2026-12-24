"""The planner against brute force, the ranges, the process simulation, and scenarios in the service."""
import itertools
import json
import random

import pytest

from waypoint import audit, export, flow, planner, ranges
from waypoint.data import SETTINGS
from waypoint.engagement import Engagement, EngagementError
from waypoint.platform.adapters import Mock
from waypoint.platform.auth import Forbidden, sign
from waypoint.platform.store import Store
from waypoint.service import ENV, Service, T0, demo_run, published_engagement


@pytest.fixture(scope="module")
def steps():
    return published_engagement().audit()["steps"]


def fake(i, r):
    pick = r.choice(["workflow", "agent", "assist"])
    return {"id": f"X-{i}", "lane": r.choice(["A", "B"]), "after": [f"X-{j}" for j in range(i) if r.random() < 0.25], "problems": [], "volume": 50, "minutes": 10,
            "score": {"pick": pick, "risk": r.choice(["low", "medium", "high"]), "days": r.randint(2, 7), "value": r.randint(500, 9000), "run": r.randint(0, 400), "saved": 5.0}}


def brute(steps, st, sc):
    """Every possible plan, one by one."""
    best = 0 if not any(v != "out" for v in sc["pins"].values()) else None
    pool = [s for s in steps if sc["pins"].get(s["id"]) != "out" and (s["id"] in sc["pins"] or planner.LEVEL[s["score"]["risk"]] <= planner.LEVEL[sc["max_risk"]])]
    for at in itertools.product((0, 1, 2, None), repeat=len(pool)):
        where = {s["id"]: k for s, k in zip(pool, at) if k is not None}
        if any(v != "out" and (i not in where or (v != "in" and where[i] != v)) for i, v in sc["pins"].items()):
            continue
        on = [(s, where[s["id"]]) for s in pool if s["id"] in where]
        if any(sum(s["score"]["days"] for s, k in on if k == j) > sc["sprint_days"] for j in range(3)):
            continue
        if sc["budget"] is not None and sum(s["score"]["days"] * st["day_rate"] for s, _ in on) > sc["budget"]:
            continue
        if sc["team_limit"] and any(sum(1 for s, k in on if k == j and s["lane"] == n) > sc["team_limit"] for j in range(3) for n in "AB"):
            continue
        if any(d in where and where[d] >= k for s, k in on for d in s["after"]):
            continue
        worth = sum((s["score"]["value"] - s["score"]["run"]) * (sc["horizon"] - k - 1) - s["score"]["days"] * st["day_rate"] * 12 for s, k in on)
        best = worth if best is None else max(best, worth)
    return best


def test_the_planner_finds_the_same_optimum_as_trying_every_plan():
    r = random.Random(4)
    for n in range(60):
        S = [fake(i, r) for i in range(6)]
        given = {"budget": r.choice([None, 6000, 11000]), "sprint_days": r.choice([6, 9, 14]), "max_risk": r.choice(["low", "medium", "high"]), "team_limit": r.choice([None, 1, 2]),
                 "horizon": r.choice([12, 24, 36]), "pins": r.choice([{}, {}, {"X-1": "out"}, {"X-2": 1}, {"X-3": "in"}])}
        sc = planner.scenario(given, SETTINGS, S)
        got, want = planner.solve(S, SETTINGS, sc), brute(S, SETTINGS, sc)
        assert got["feasible"] == (want is not None), (n, given)
        if want is not None:
            assert got["net"] == round(want / 12) and got["exact"], (n, given)


def test_a_plan_keeps_every_limit(steps):
    p = planner.plan(steps, SETTINGS, {"budget": 15000, "sprint_days": 7, "team_limit": 1, "max_risk": "medium", "horizon": 36})
    by = {s["id"]: s for s in steps}
    at = {i: k for k, sp in enumerate(p["sprints"]) for i in sp}
    assert at and p["cost"] <= 15000 and all(u <= 7 for u in p["used"])
    assert all(by[i]["score"]["risk"] != "high" for i in at)
    assert all(len({by[i]["lane"] for i in sp}) == len(sp) for sp in p["sprints"])
    assert all(at[d] < at[i] for i in at for d in by[i]["after"] if d in at)


def test_it_beats_the_ranked_roadmap_and_says_why_steps_are_out(steps):
    sc = planner.scenario({"horizon": 12}, SETTINGS)
    ranked = planner.evaluate(steps, audit.roadmap(steps)["sprints"], SETTINGS, sc)
    p = planner.plan(steps, SETTINGS, {"horizon": 12})
    assert p["net"] > ranked["net"]
    out = {r["step"]: r for r in p["left_out"]}
    assert out["S-11"]["why"] == "return" and out["S-11"]["months"] > 12
    assert out["S-01"]["why"] == "room" and out["S-01"]["loss"] > 0
    assert {r["step"] for r in planner.plan(steps, SETTINGS, {"max_risk": "medium"})["left_out"] if r["why"] == "risk"} == {"S-07", "S-08", "S-11"}
    nets = [f["net"] for f in p["frontier"]]
    assert nets == sorted(nets) and nets[-1] == p["net"]


def test_pins_that_cant_fit_are_reported_not_ignored(steps):
    assert not planner.plan(steps, SETTINGS, {"budget": 1000, "pins": {"S-09": "in"}})["feasible"]


@pytest.mark.parametrize("bad", [{"budget": -1}, {"budget": float("nan")}, {"budget": "10"}, {"sprint_days": 0}, {"max_risk": "none"}, {"team_limit": 1.5}, {"team_limit": True}, {"horizon": 18},
                                 {"stance": "bold"}, {"pins": {"S-06": 3}}, {"pins": {"S-06": True}}, {"pins": {"S-06": 1.0}}, {"pins": {"S-04": "in"}}, {"pins": []}, {"nodes": 10**9}, [], "x"])
def test_bad_scenarios_are_refused(steps, bad):
    if bad == []:
        assert planner.scenario(bad, SETTINGS)["pins"] == {}   # nothing given: the defaults
        return
    with pytest.raises(planner.BadScenario):
        planner.scenario(bad, SETTINGS, steps)


# ---------------------------------------------------------------- ranges
def test_a_range_follows_where_the_number_came_from(steps):
    by = {s["id"]: s for s in steps}
    assert ranges.basis(by["S-01"], "volume") == "hedged"      # "about 85 quote requests"
    assert ranges.basis(by["S-08"], "minutes") == "quoted"     # "4 minutes each"
    assert ranges.basis(by["S-02"], "volume") == "client" and ranges.basis(by["S-07"], "volume") == "assumed"

    def width(sid, kind):
        lo, mid, hi = ranges.span(by[sid], kind)
        return (hi - lo) / mid
    assert width("S-08", "minutes") < width("S-02", "volume") < width("S-01", "volume") < width("S-07", "volume")


def test_steps_that_quote_the_same_line_share_the_number(steps):
    a = next(a for a in ranges.assumptions(steps) if a["key"].startswith("volume:INT-1:0"))
    assert a["steps"] == ["S-01", "S-03"]


def test_the_simulation_is_repeatable_and_wider_when_less_is_known(steps):
    sprints = planner.plan(steps, SETTINGS)["sprints"]
    a = ranges.simulate(steps, sprints, SETTINGS, 24)
    assert a == ranges.simulate(steps, sprints, SETTINGS, 24) and a["p10"] < a["p50"] < a["p90"] and sum(h["n"] for h in a["hist"]) == ranges.DRAWS
    e = published_engagement()
    e.set_range("S-03", "volume", 20, 200, "alex")
    b = ranges.simulate(e.audit()["steps"], sprints, SETTINGS, 24)
    assert b["p90"] - b["p10"] > a["p90"] - a["p10"]
    assert ranges.simulate(steps, [[], [], []], SETTINGS)["positive"] == 0


def test_the_number_xero_later_disproves_is_flagged_as_worth_checking(steps):
    """Before anything is measured, the 60 overdue invoices Alex assumed can already flip the decision."""
    p = planner.plan(steps, SETTINGS, {"horizon": 12})
    row = next(r for r in ranges.sensitivity(steps, p["sprints"], SETTINGS, 12) if r["key"] == "volume:S-07")
    assert row["flips"] and row["value"] < row["breakeven"] < row["hi"] and not row["in_plan"]
    s = dict(next(s for s in steps if s["id"] == "S-07"), volume=row["breakeven"])
    assert abs(ranges.net(s, 0, 12, SETTINGS)) < 15   # at the break-even it neither gains nor loses


# ---------------------------------------------------------------- process simulation
def test_the_bottleneck_moves_as_the_plan_ships(steps):
    st = flow.stages(steps, SETTINGS, planner.plan(steps, SETTINGS)["sprints"])
    use = [{r["role"]: r["use"] for r in x["roles"]} for x in st]
    assert st[0]["bottleneck"] == "Coordinator" and use[0]["Coordinator"] > 90
    assert st[1]["bottleneck"] == "Finance"                       # quotes move, invoicing is next
    assert all(use[k + 1][r] <= use[k][r] for k in range(3) for r in use[0])
    lead = [next(s for s in x["streams"] if s["id"] == "S-01")["lead"] for x in st]
    assert lead[-1] < lead[0]


def test_queues_grow_when_a_role_has_fewer_hours(steps):
    def quotes(hours):
        x = flow.run(steps, dict(SETTINGS, staff=dict(SETTINGS["staff"], Coordinator=hours)))
        return next(s for s in x["streams"] if s["id"] == "S-01")["lead90"], next(r for r in x["roles"] if r["role"] == "Coordinator")["use"]
    (calm, low), (busy, over) = quotes(120), quotes(55)
    assert low < 60 and over > 100 and busy > calm * 5


# ---------------------------------------------------------------- the engagement and the service
def test_an_adopted_plan_drives_the_roadmap_and_follows_edits():
    e = published_engagement()
    ranked = e.audit()["roadmap"]
    with pytest.raises(EngagementError):
        e.adopt({}, "rita")
    with pytest.raises(EngagementError):
        e.adopt({"budget": 100, "pins": {"S-06": "in"}}, "alex")
    e.adopt({"horizon": 12}, "alex")
    assert e.published is None and "S-07" not in sum(e.audit()["roadmap"]["sprints"], [])
    e.set_number("S-07", "volume", 141, "rita")
    assert "S-07" in sum(e.audit()["roadmap"]["sprints"], [])      # the measured volume makes it pay
    e.adopt(None, "alex")
    e.set_number("S-07", "volume", 60, "alex")
    assert e.audit()["roadmap"] == ranked


def test_asking_the_client_for_a_number():
    e = published_engagement()
    with pytest.raises(EngagementError):
        e.ask("S-07", "volume", "rita")
    e.ask("S-07", "volume", "alex")
    e.ask("S-07", "minutes", "alex")
    assert e.published                       # a question doesn't withdraw the report
    e.set_number("S-07", "volume", 140, "rita")
    assert e.asked == {("S-07", "minutes")} and not e.published
    e.confirm("S-07", "rita")
    assert e.asked == set()


def test_ranges_and_hours_are_checked():
    e = Engagement()
    for call in (lambda: e.set_range("S-03", "volume", 90, 200, "alex"), lambda: e.set_range("S-03", "volume", 0, 200, "alex"), lambda: e.set_range("S-03", "fit", 1, 2, "alex"),
                 lambda: e.set_staff("Finance", 10, "rita"), lambda: e.set_staff("Legal", 10, "alex"), lambda: e.set_staff("Finance", float("inf"), "alex")):
        with pytest.raises(EngagementError):
            call()
    e.set_staff("Finance", 80, "alex")
    assert Engagement().settings["staff"]["Finance"] == 46   # the defaults aren't shared between engagements


def test_a_scenario_becomes_a_replan_the_client_approves():
    svc = demo_run()
    before = svc.current()["sprints"]
    live = {r["step"] for r in svc.s.list("live")}
    with pytest.raises(Forbidden):
        svc.propose_scenario("rita", {})
    with pytest.raises(planner.BadScenario):
        svc.propose_scenario("alex", {"pins": {"S-06": 2}})       # already live
    with pytest.raises(planner.BadScenario):
        svc.propose_scenario("alex", {"pins": {"S-09": 0}})       # days 1-30 are over on 11 January
    with pytest.raises(planner.BadScenario):
        svc.propose_scenario("alex", {"from": 0})
    r = svc.propose_scenario("alex", {"horizon": 24})
    assert set(r["to"]["sprints"][0]) == live and r["_status"] == "proposed" and svc.current()["sprints"] == before
    assert "S-07" in r["to"]["sprints"][1]                        # planned on the volume Xero shows
    newer = svc.propose_scenario("alex", {"horizon": 24, "pins": {"S-08": "out"}})
    assert svc.s.get("replans", r["id"])["_status"] == "superseded"
    svc.send_replan("alex", newer["id"])
    svc.approve_replan("rita", newer["id"])
    svc.jobs.run_due()
    assert svc.reports[-1]["version"] == 3 and svc.reports[-1]["roadmap"] == newer["to"]


def test_scenario_endpoints():
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from waypoint.api import make_app
    svc = Service(Store(clock=lambda: float(T0)), {k: Mock(k) for k in ENV})
    c, as_ = TestClient(make_app(svc, secret="s" * 40)), lambda u: {"Authorization": "Bearer " + sign("s" * 40, u, now=T0)}
    assert c.post("/api/scenarios", json={}).status_code == 401
    r = c.post("/api/scenarios", json={"budget": 12000}, headers=as_("rita")).json()
    assert r["plan"]["cost"] <= 12000 and r["plan"]["net"] >= 0 and len(r["stages"]) == 4 and r["risk"]["p10"] < r["risk"]["p90"]
    assert c.post("/api/scenarios", json={"budget": -5}, headers=as_("rita")).status_code == 422
    assert c.post("/api/scenarios", json={"pins": [1]}, headers=as_("rita")).status_code == 422
    assert c.post("/api/replans", json={}, headers=as_("rita")).status_code == 403
    assert c.post("/api/replans", json={"horizon": 12}, headers=as_("alex")).status_code == 201
    r = c.get("/api/opportunities.csv", headers=as_("rita"))
    assert r.headers["content-type"].startswith("text/csv") and "S-03" in r.text


def test_an_export_cant_carry_a_formula(steps):
    S = json.loads(json.dumps(steps))
    S[0]["name"], S[1]["name"] = '=HYPERLINK("http://x.example","open")', "@SUM(A1)"
    text = export.opportunities(S, [[], [], []])
    assert "'=HYPERLINK" in text and "'@SUM" in text and ",=" not in text and ',"=' not in text
    assert "S-06b" not in text   # duplicates are not exported
