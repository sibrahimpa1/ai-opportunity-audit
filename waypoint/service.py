"""The service after the report: the roadmap is delivered, and the audit's numbers are checked
against what the client's systems show, as background jobs with roles and a hash-chained audit log.

- The builder marks a step live with the id of its Make scenario or agent. A job checks with the
  platform that it exists and is switched on; only then does it count as live.
- Every Monday a job per live automation pulls last week's runs: items handled, and items a person
  still had to handle. Hours saved are measured, not forecast, and set against the business case.
- For planned steps whose system has an API (Xero, Deputy), another job counts the real monthly
  volume. When a number in the report is off by more than the tolerance for two weeks in a row, it is
  flagged with who gave it (a source quote, the client's confirmation or the consultant's assumption).
- If the measured numbers change the order of the remaining sprints, the service proposes a re-plan.
  The consultant sends it, the client approves it, and a new version of the report is issued once.
"""
from __future__ import annotations

import calendar
import json
import logging
import time

from . import audit
from .data import PICKS
from .engagement import Engagement
from .platform.adapters import Mock
from .platform.audit import Audit
from .platform.auth import Forbidden, Roles
from .platform.jobs import Jobs, Permanent
from .platform.store import Store

log = logging.getLogger("waypoint")

USERS = {"alex": {"name": "Alex Morgan", "role": "Consultant"}, "rita": {"name": "Rita Ames", "role": "Client"},
         "noor": {"name": "Noor Haddad", "role": "Builder"}, "ivy": {"name": "Ivy Chen", "role": "Admin"}}
PERMISSIONS = {
    "step.ship": ["Builder"], "replan.send": ["Consultant"], "replan.approve": ["Client"], "measure.run": ["Consultant", "Admin"],
    "errors.manage": ["Admin"], "settings.edit": ["Admin"], "read": ["Consultant", "Client", "Builder", "Admin"],
}
DEFAULT_SETTINGS = {"measure_weekday": "Mon", "measure_hour": 7, "tolerance": 0.30, "weeks_to_confirm": 2, "report_to": "rita@halden.example"}
ENV = {"Make": ["MAKE_API_TOKEN", "MAKE_TEAM_ID"], "Claude agent": ["ANTHROPIC_API_KEY", "AGENT_LOG_URL"], "Xero": ["XERO_CLIENT_ID", "XERO_CLIENT_SECRET"],
       "Deputy": ["DEPUTY_TOKEN"], "Email": ["SMTP_URL"]}
PLATFORM = {"workflow": "Make", "agent": "Claude agent", "assist": "Claude agent"}
# planned steps whose volume the client's systems can count, and how
COUNTABLE = {"S-07": ("Xero", "overdue invoices sent a reminder"), "S-08": ("Xero", "bank lines to reconcile"),
             "S-10": ("Deputy", "sick calls logged"), "S-11": ("Deputy", "timesheets submitted")}
T0 = calendar.timegm((2026, 12, 7, 8, 0, 0))  # Mon 7 Dec 2026: day 1 of the roadmap
WEEKS = 52 / 12


def at(m, d, h, mi=0):
    return calendar.timegm((2026 if m == 12 else 2027, m, d, h, mi, 0))


def fmt(ts):
    t = time.gmtime(ts)
    return f"{time.strftime('%a', t)} {t.tm_mday} {time.strftime('%b', t)} {t.tm_hour:02d}:{t.tm_min:02d}"


def week(ts):
    t = time.gmtime(ts)
    return f"{t.tm_year}-{t.tm_mon:02d}-{t.tm_mday:02d}"


def published_engagement():
    """The engagement as the report was published: the consultant's fixes and the client's confirmations."""
    e = Engagement()
    e.use_source("S-03", "SOP-1", 4, "alex")
    e.set_number("S-07", "volume", 60, "alex")
    for sid in ("S-02", "S-04", "S-05", "S-11", "S-12"):
        e.confirm(sid, "rita")
    e.publish("alex")
    return e


class Service:
    def __init__(self, store=None, adapters=None, engagement=None):
        self.s = store or Store()
        self.audit = Audit(self.s)
        self.jobs = Jobs(self.s, self.audit, base_delay=300)
        self.roles = Roles(USERS, PERMISSIONS)
        self.adapters = adapters or {k: Mock(k) for k in ENV}
        self.e = engagement or published_engagement()
        self.measured = {}           # step id -> {"volume": n} from the systems, once confirmed
        self.reports = [{"version": 1, "at": "Mon 7 Dec 08:00", "roadmap": self.plan()["roadmap"], "why": "the audit as published"}]
        for k, v in DEFAULT_SETTINGS.items():
            if self.s.setting(k) is None:
                self.s.set_setting(k, v)
        self.jobs.handler("ship.verify")(lambda p, j: self._verify(p))
        self.jobs.handler("metrics.pull")(lambda p, j: self._pull(p))
        self.jobs.handler("volume.check")(lambda p, j: self._count(p))
        self.jobs.handler("report.issue")(lambda p, j: self._issue(p))
        self.jobs.handler("notify")(lambda p, j: self.adapters["Email"].call("send", to=p.get("to") or self.s.setting("report_to"), subject=p["subject"], text=p["text"]))

    # ---------------------------------------------------------------- helpers
    def _require(self, user, perm):
        try:
            return self.roles.require(user, perm)
        except Forbidden as e:
            self.audit.record(user, "refused", perm, {"why": str(e)}, USERS.get(user, {}).get("role"))
            raise

    def _refuse(self, user, perm, why):
        self.audit.record(user, "refused", perm, {"why": why}, USERS[user]["role"])
        raise Forbidden(why)

    def plan(self, measured=None):
        edits = json.loads(json.dumps(self.e.edits))
        for sid, m in (self.measured if measured is None else measured).items():
            edits.setdefault(sid, {})["volume"] = {"value": m["volume"], "by": "measured"}
        return audit.build(self.e.recorded, self.e.settings, edits)

    def published(self):
        """The plan as the report was published, before any measured number replaced an estimate."""
        return audit.build(self.e.recorded, self.e.settings, self.e.edits)

    def step(self, sid, plan=None):
        return audit.steps_by((plan or self.plan())["steps"], sid)

    def source_of(self, sid):
        """Who gave the report's volume for a step."""
        s = self.step(sid, audit.build(self.e.recorded, self.e.settings, self.e.edits))
        c = s["confirmed"]["volume"]
        if c is True:
            return f"quoted in {s['source']['source']}" if s.get("source") else "quoted in the sources"
        return {"rita": "confirmed by Rita Ames, the client", "alex": "Alex Morgan's assumption"}.get(c, str(c))

    # ---------------------------------------------------------------- shipping
    def ship(self, user, sid, external_id):
        self._require(user, "step.ship")
        s = self.step(sid)
        if s["score"]["pick"] == "leave":
            raise ValueError(f"{sid} is left as it is in the report")
        sprint = next((k for k, sp in enumerate(self.reports[-1]["roadmap"]["sprints"]) if sid in sp), None)
        if sprint is None:
            raise ValueError(f"{sid} is not on the roadmap")
        self.s.put("live", sid, {"step": sid, "name": s["name"], "pick": s["score"]["pick"], "platform": PLATFORM[s["score"]["pick"]],
                                 "external_id": external_id, "shipped_by": user, "shipped_at": fmt(self.s.clock()), "sprint": sprint + 1}, status="checking")
        self.audit.record(user, "step.shipped", sid, {"external_id": external_id}, USERS[user]["role"])
        return self.jobs.enqueue("ship.verify", {"step": sid}, key=f"verify:{sid}:{external_id}")

    def _verify(self, p):
        rec = self.s.get("live", p["step"])
        r = self.adapters[rec["platform"]].call("get", id=rec["external_id"])
        if not r.get("active", True):
            raise Permanent(f"{rec['external_id']} is not switched on")
        rec = {k: v for k, v in rec.items() if not k.startswith("_")}
        self.s.put("live", p["step"], rec, status="live")
        self.audit.record("system", "step.live", p["step"], {"external_id": rec["external_id"]})
        return {"live": True}

    # ---------------------------------------------------------------- weekly measurements
    def weekly(self):
        """Monday morning: one job per live automation and one per countable planned step."""
        wk = week(self.s.clock())
        for rec in self.s.list("live", status="live"):
            self.jobs.enqueue("metrics.pull", {"step": rec["step"], "week": wk}, key=f"pull:{rec['step']}:{wk}")
        live = {r["step"] for r in self.s.list("live")}
        for sid in COUNTABLE:
            if sid not in live:
                self.jobs.enqueue("volume.check", {"step": sid, "week": wk}, key=f"count:{sid}:{wk}")

    def _pull(self, p):
        rec = self.s.get("live", p["step"])
        s = self.step(p["step"])
        r = self.adapters[rec["platform"]].call("runs", id=rec["external_id"], week=p["week"])
        items, exc = r["items"], r["exceptions"]
        share = PICKS[s["score"]["pick"]]["share"]
        saved_wk = round((items - exc) * s["minutes"] / 60 * share, 1)
        forecast_wk = round(self.step(p["step"], self.published())["score"]["saved"] / WEEKS, 1)
        row = {"step": p["step"], "week": p["week"], "items": items, "exceptions": exc, "exception_rate": round(exc / items, 2) if items else 0,
               "saved": saved_wk, "forecast": forecast_wk, "note": r.get("note", "")}
        self.s.put("weeks", f"{p['step']}:{p['week']}", row)
        self._compare(p["step"], items * WEEKS, p["week"], f"the {rec['platform']} run log")
        if row["exception_rate"] > 0.2:
            self._flag(p["step"], "exceptions", f"people still handle {row['exception_rate']:.0%} of items: {r.get('note') or 'see the run log'}",
                       p["week"], {"rate": row["exception_rate"]})
        return row

    def _count(self, p):
        system, what = COUNTABLE[p["step"]]
        r = self.adapters[system].call("count", what=what, week=p["week"])
        self.s.put("counts", f"{p['step']}:{p['week']}", {"step": p["step"], "week": p["week"], "system": system, "what": what, "count": r["count"]})
        self._compare(p["step"], r["count"] * WEEKS, p["week"], system)
        return r

    def _compare(self, sid, monthly, wk, where):
        report = self.step(sid, audit.build(self.e.recorded, self.e.settings, self.e.edits))["volume"]
        off = (monthly - report) / report
        hist = self.s.get("deviations", sid) or {"step": sid, "weeks": []}
        weeks = [w for w in hist["weeks"] if w["week"] != wk] + [{"week": wk, "monthly": round(monthly), "off": round(off, 2)}]
        self.s.put("deviations", sid, {"step": sid, "report": report, "source": self.source_of(sid), "where": where, "weeks": weeks})
        tol, need = float(self.s.setting("tolerance")), int(self.s.setting("weeks_to_confirm"))
        recent = weeks[-need:]
        if len(recent) == need and all(abs(w["off"]) > tol and (w["off"] > 0) == (off > 0) for w in recent):
            avg = round(sum(w["monthly"] for w in recent) / need)
            if self.measured.get(sid, {}).get("volume") != avg:
                self.measured[sid] = {"volume": avg, "since": wk}
                self._flag(sid, "volume", f"the report says {report} a month, {self.source_of(sid)}; {where} shows about {avg}", wk,
                           {"report": report, "measured": avg})
                self._replan(wk)

    def _flag(self, sid, kind, text, wk, detail):
        fid = f"{sid}:{kind}"
        if self.s.get("flags", fid):
            return
        self.s.put("flags", fid, {"id": fid, "step": sid, "kind": kind, "text": text, "week": wk, **detail}, status="open")
        self.audit.record("measure", "flag", sid, {"kind": kind, "why": text})

    # ---------------------------------------------------------------- re-plan and new report
    def _replan(self, wk):
        cur, new = self.reports[-1]["roadmap"], self.plan()["roadmap"]
        if cur["sprints"][1:] == new["sprints"][1:]:
            return
        pid = f"RP-{len(self.s.list('replans')) + 1}"
        moves = []
        for k in (1, 2):
            for sid in new["sprints"][k]:
                was = next((i for i, sp in enumerate(cur["sprints"]) if sid in sp), 3)
                if was != k:
                    moves.append({"step": sid, "from": was + 1, "to": k + 1})
        steps = self.plan()["steps"]
        self.s.put("replans", pid, {"id": pid, "week": wk, "from": cur, "to": new, "moves": moves,
                                    "because": [{"step": sid, "volume": m["volume"], "value": audit.steps_by(steps, sid)["score"]["value"]} for sid, m in self.measured.items()],
                                    "sent_by": None, "approved_by": None}, status="proposed")
        self.audit.record("measure", "replan.proposed", pid, {"moves": moves})

    def send_replan(self, user, pid):
        self._require(user, "replan.send")
        r = self.s.get("replans", pid)
        if r is None:
            raise KeyError(pid)
        r = {k: v for k, v in r.items() if not k.startswith("_")} | {"sent_by": user, "sent_at": fmt(self.s.clock())}
        self.s.put("replans", pid, r, status="sent")
        self.audit.record(user, "replan.sent", pid, {}, USERS[user]["role"])
        self.jobs.enqueue("notify", {"subject": f"Re-plan {pid} for your approval", "text": "; ".join(f"{m['step']}: days {30 * m['from'] - 29}-{30 * m['from']} to {30 * m['to'] - 29}-{30 * m['to']}" for m in r["moves"])},
                          key=f"notify:replan:{pid}")
        return r

    def approve_replan(self, user, pid):
        self._require(user, "replan.approve")
        r = self.s.get("replans", pid)
        if r is None:
            raise KeyError(pid)
        if r["_status"] != "sent":
            self._refuse(user, "replan.approve", f"{pid} has not been sent by the consultant yet")
        r = {k: v for k, v in r.items() if not k.startswith("_")} | {"approved_by": user, "approved_at": fmt(self.s.clock())}
        self.s.put("replans", pid, r, status="approved")
        self.audit.record(user, "replan.approved", pid, {}, USERS[user]["role"])
        v = self.reports[-1]["version"] + 1
        self.jobs.enqueue("report.issue", {"version": v, "replan": pid}, key=f"report:v{v}")
        return r

    def _issue(self, p):
        if any(x["version"] == p["version"] for x in self.reports):
            return {"version": p["version"], "duplicate": True}
        r = self.s.get("replans", p["replan"])
        self.adapters["Email"].call("send", to=self.s.setting("report_to"), subject=f"Halden roadmap, version {p['version']}",
                                    text="Measured volumes replace the estimates they disproved; the remaining sprints are re-ordered.")
        self.reports.append({"version": p["version"], "at": fmt(self.s.clock()), "roadmap": r["to"], "why": f"re-plan {p['replan']} approved by {USERS[r['approved_by']]['name']}"})
        self.audit.record("system", "report.issued", f"v{p['version']}", {"replan": p["replan"]})
        return {"version": p["version"]}

    # ---------------------------------------------------------------- settings, errors, views
    def update_setting(self, user, key, value):
        self._require(user, "settings.edit")
        if key not in DEFAULT_SETTINGS:
            raise KeyError(key)
        old = self.s.setting(key)
        self.s.set_setting(key, value)
        self.audit.record(user, "setting.changed", key, {"from": old, "to": value}, USERS[user]["role"])
        return {key: value}

    def error_action(self, user, job_id, action):
        self._require(user, "errors.manage")
        return (self.jobs.retry if action == "retry" else self.jobs.drop)(job_id, actor=user)

    def integrations(self):
        return [dict(a.status(), env=ENV[k]) for k, a in self.adapters.items()]

    def benefits(self):
        rows = []
        for rec in self.s.list("live"):
            ws = sorted((w for w in self.s.list("weeks") if w["step"] == rec["step"]), key=lambda w: w["week"])
            s = self.step(rec["step"], self.published())
            rows.append({"step": rec["step"], "name": rec["name"], "pick": rec["pick"], "status": rec["_status"], "shipped_at": rec["shipped_at"],
                         "external_id": rec["external_id"], "weeks": ws, "forecast_month": s["score"]["saved"],
                         "measured_month": round(sum(w["saved"] for w in ws[-2:]) / max(1, len(ws[-2:])) * WEEKS, 1) if ws else None})
        return sorted(rows, key=lambda r: r["step"])


def demo_run():
    """Mon 7 Dec 2026 to Mon 11 Jan 2027 with a fake clock. Noor ships the first sprint: the invoice
    scenario in Make on Wed 9 Dec, the quote-reading agent on Fri 11 Dec (Rita is refused: only the
    builder ships), the timesheet assistant on Mon 14 Dec. Every Monday at 07:00 the service pulls each
    automation's runs and counts the volumes of planned steps in Xero and Deputy. The agent hands a
    third of the quote emails to a person (scanned PDFs). Xero shows about 140 overdue invoices a month,
    not the 60 Alex assumed; Deputy shows about 52 timesheets, not the 12 Rita confirmed. After two weeks
    the service proposes a re-plan: chasing overdue invoices moves from days 61-90 to days 31-60. Rita is
    refused approving it before Alex sends it; Alex sends it; Noor is refused approving it; Rita
    approves; version 2 of the report is emailed once (the first send times out and retries)."""
    from .platform import logs
    logs.setup()
    clock = [float(T0)]
    adapters = {k: Mock(k) for k in ENV}
    svc = Service(Store(clock=lambda: clock[0]), adapters)

    def runs(id, week):
        n = int(week[-2:]) + int(week[5:7])
        if id == "make-482113":
            return {"items": 31 + n % 4, "exceptions": 1, "note": "one shift export with a missing site code"}
        if id == "agent-quotes-01":
            return {"items": 19 + n % 3, "exceptions": 6 + n % 2, "note": "scanned PDF quote requests the agent can't read"}
        return {"items": 11 + n % 3, "exceptions": 1, "note": "a timesheet with a missing break"}

    def count(what, week):
        n = int(week[-2:])
        return {"count": {"overdue invoices sent a reminder": 31 + n % 4, "bank lines to reconcile": 33 + n % 3, "sick calls logged": 10 + n % 3,
                          "timesheets submitted": 12 + n % 2}[what]}

    adapters["Make"].responses.update(runs=runs, get=lambda id: {"id": id, "active": True})
    adapters["Claude agent"].responses.update(runs=runs, get=lambda id: {"id": id, "active": True})
    adapters["Xero"].responses["count"] = count
    adapters["Deputy"].responses["count"] = count

    def attempt(fn, *a):
        try:
            return fn(*a)
        except (Forbidden, KeyError, ValueError) as e:
            log.info("refused", extra={"ctx": {"action": fn.__name__, "why": str(e)}})

    def until(ts):
        while clock[0] < ts:
            svc.jobs.run_due()
            t = time.gmtime(clock[0])
            if t.tm_wday == 0 and t.tm_hour == int(svc.s.setting("measure_hour")) and t.tm_min == 0:
                svc.weekly()
            clock[0] += 60
        svc.jobs.run_due()

    until(at(12, 9, 15))
    svc.ship("noor", "S-06", "make-482113")
    until(at(12, 11, 11))
    attempt(svc.ship, "rita", "S-01", "agent-quotes-01")
    svc.ship("noor", "S-01", "agent-quotes-01")
    until(at(12, 14, 10))
    svc.ship("noor", "S-11", "agent-timesheets-01")
    until(at(12, 21, 9))
    pid = svc.s.list("replans")[0]["id"]
    attempt(svc.approve_replan, "rita", pid)
    svc.send_replan("alex", pid)
    until(at(12, 22, 10))
    attempt(svc.approve_replan, "noor", pid)
    adapters["Email"].fail_next(1, ConnectionError("SMTP: connection timed out"))
    svc.approve_replan("rita", pid)
    attempt(svc.update_setting, "alex", "tolerance", 0.5)
    until(at(1, 4, 6, 59))
    adapters["Deputy"].fail_next(4, PermissionError("Deputy API: 401, token expired"))
    until(at(1, 5, 9))
    for j in svc.jobs.list("dead"):
        svc.error_action("ivy", j["id"], "retry")   # Ivy renews the Deputy token, then retries
    until(at(1, 11, 9))
    svc.update_setting("ivy", "report_to", "ops@halden.example")
    return svc


def svc_payload(svc=None):
    """Everything the Delivery and Admin views show, from one deterministic demo run."""
    svc = svc or demo_run()
    jobs = svc.jobs.list(limit=500)
    return {
        "users": USERS, "now": fmt(svc.s.clock()), "benefits": svc.benefits(),
        "deviations": sorted(svc.s.list("deviations"), key=lambda d: d["step"]),
        "flags": sorted(svc.s.list("flags"), key=lambda f: f["week"]), "replans": svc.s.list("replans"), "reports": svc.reports,
        "counts": svc.jobs.counts(), "kinds": {k: sum(1 for j in jobs if j["kind"] == k) for k in sorted({j["kind"] for j in jobs})},
        "jobs": [{"id": j["id"], "kind": j["kind"], "key": j["idempotency_key"], "status": j["status"], "attempts": j["attempts"],
                  "error": j["last_error"], "at": fmt(j["created_at"])} for j in jobs if j["attempts"] > 1 or j["kind"] in ("ship.verify", "report.issue", "notify")],
        "incidents": [dict(e, at=fmt(e["at"])) for e in svc.audit.entries(limit=500) if e["action"] in ("job.dead", "job.retry", "job.drop")][::-1],
        "audit": [dict(e, at=fmt(e["at"])) for e in svc.audit.entries(limit=200)], "verify": svc.audit.verify(),
        "matrix": svc.roles.matrix(), "integrations": svc.integrations(),
        "settings": {k: svc.s.setting(k) for k in DEFAULT_SETTINGS},
    }
