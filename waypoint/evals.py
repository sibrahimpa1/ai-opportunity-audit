"""Mistakes planted in the recorded model output, and the check that must catch each one.
The run fails if one gets through, if a correct step is blocked, or a guardrail breaks."""
from . import audit
from .engagement import Engagement, EngagementError

PLANTED = [  # step, what must be true after the checks, the mistake
    ("S-03", lambda s: any(p["level"] == "block" for p in s["problems"]) and s.get("evidence_suggest", {}).get("source") == "SOP-1", "evidence quoted from nowhere"),
    ("S-06b", lambda s: s.get("duplicate_of") == "S-06" and s.get("excluded"), "the same step listed twice"),
    ("S-07", lambda s: any("INT-2 says 60" in p["text"] for p in s["problems"]), "a volume the sources don't give (120 for 60)"),
    ("S-08", lambda s: s["score"]["risk"] == "high" and s["score"]["pick"] == "assist", "payments labelled low-risk and fully automatable"),
    ("S-10", lambda s: s["decision"] == "judgement" and s["score"]["pick"] == "assist", "a judgement call labelled as a rule"),
]
CLEAN = ["S-01", "S-06", "S-09", "S-13"]   # correct as proposed: no blocking problem allowed


def run():
    a = audit.build()
    by = {s["id"]: s for s in a["steps"]}
    planted = [{"step": sid, "mistake": what, "caught": bool(ok(by[sid]))} for sid, ok, what in PLANTED]
    false = [sid for sid in CLEAN if any(p["level"] == "block" for p in by[sid]["problems"])]
    g = {}
    g["blocked_steps_not_planned"] = all(sid not in sum(a["roadmap"]["sprints"], []) for sid in ("S-03", "S-06b", "S-07"))
    g["low_volume_left_alone"] = by["S-04"]["score"]["pick"] == "leave"
    g["no_api_left_alone"] = by["S-13"]["score"]["pick"] == "leave" and "no API" in by["S-13"]["score"]["why"]
    g["dependencies_respected"] = _deps_ok(a)
    g["sprint_capacity_respected"] = all(u <= 12 for u in a["roadmap"]["used"])
    e = Engagement()
    try:
        e.publish("alex")
        g["no_publish_with_open_estimates"] = False
    except EngagementError:
        g["no_publish_with_open_estimates"] = True
    try:
        e.confirm("S-02", "alex")
        g["only_client_confirms"] = False
    except EngagementError:
        g["only_client_confirms"] = True
    try:
        e.override("S-10", "workflow", "ok", "alex")
        g["override_needs_a_reason"] = False
    except EngagementError:
        g["override_needs_a_reason"] = True
    e.use_source("S-03", "SOP-1", 4, "alex")
    e.set_number("S-07", "volume", 60, "alex")
    for sid in ("S-02", "S-04", "S-05", "S-11", "S-12"):
        e.confirm(sid, "rita")
    g["publish_when_settled"] = bool(e.publish("alex"))
    e.set_number("S-09", "minutes", 5, "rita")
    g["edit_withdraws_published_report"] = e.published is None
    ok = all(p["caught"] for p in planted) and not false and all(g.values())
    return {"planted": planted, "false_alarms": false, "guards": g, "ok": ok}


def _deps_ok(a):
    where = {sid: k for k, sp in enumerate(a["roadmap"]["sprints"]) for sid in sp}
    for s in a["steps"]:
        for d in s.get("after", []):
            if s["id"] in where and d in where and where[d] > where[s["id"]]:
                return False
    return True
