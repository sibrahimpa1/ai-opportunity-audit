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
import re
import time

from . import audit, blueprint, export, flow, planner, ranges
from .data import PICKS, number
from .engagement import Engagement
from .platform.adapters import Mock
from .platform.audit import Audit
from .platform.auth import Forbidden, Roles
from .platform.jobs import Jobs, Permanent
from .platform.store import Conflict, Store

log = logging.getLogger("waypoint")

USERS = {"alex": {"name": "Alex Morgan", "role": "Consultant"}, "rita": {"name": "Rita Ames", "role": "Client"},
         "noor": {"name": "Noor Haddad", "role": "Builder"}, "ivy": {"name": "Ivy Chen", "role": "Admin"}}
PERMISSIONS = {
    "step.ship": ["Builder"], "replan.send": ["Consultant"], "replan.approve": ["Client"], "measure.run": ["Consultant", "Admin"],
    "errors.manage": ["Admin"], "settings.edit": ["Admin"], "read": ["Consultant", "Client", "Builder", "Admin"],
    "worker.run": ["Consultant", "Builder", "Admin"], "ops.read": ["Consultant", "Builder", "Admin"], "logs.read": ["Admin"],
}
DEFAULT_SETTINGS = {"measure_weekday": "Mon", "measure_hour": 7, "tolerance": 0.30, "weeks_to_confirm": 2, "report_to": "rita@halden.example"}
ENV = {"Make": ["MAKE_API_TOKEN", "MAKE_TEAM_ID"], "Claude agent": ["ANTHROPIC_API_KEY", "AGENT_LOG_URL"], "Xero": ["XERO_CLIENT_ID", "XERO_CLIENT_SECRET"],
       "Deputy": ["DEPUTY_TOKEN"], "Email": ["SMTP_URL"]}
PLATFORM = {"workflow": "Make", "agent": "Claude agent", "assist": "Claude agent"}
# planned steps whose volume the client's systems can count, and how
COUNTABLE = {"S-07": ("Xero", "overdue invoices sent a reminder"), "S-08": ("Xero", "bank lines to reconcile"),
             "S-10": ("Deputy", "sick calls logged"), "S-11": ("Deputy", "timesheets submitted")}
EXTERNAL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+")
DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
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


def monday(ts):
    """The Monday of that week, so a second run in the same week counts the same week, not a new one."""
    return week(ts - time.gmtime(ts).tm_wday * 86400)


SETTING_RULES = {
    "measure_weekday": (lambda v: v in DAYS, "Use Mon, Tue, Wed, Thu, Fri, Sat or Sun."),
    "measure_hour": (lambda v: number(v) and v == int(v) and 0 <= v <= 23, "Use an hour from 0 to 23."),
    "tolerance": (lambda v: number(v) and 0.05 <= v <= 1, "Use a share from 0.05 to 1."),
    "weeks_to_confirm": (lambda v: number(v) and v == int(v) and 1 <= v <= 8, "Use 1 to 8 weeks."),
    "report_to": (lambda v: isinstance(v, str) and bool(EMAIL.fullmatch(v)), "Enter one email address."),
}


def days(sprint):
    return "later" if sprint > 3 else f"days {30 * sprint - 29}-{30 * sprint}"


def same(a, b):
    """The same steps in the same sprints; the order inside a sprint means nothing."""
    return [set(x) for x in a["sprints"]] == [set(x) for x in b["sprints"]]


def moves(cur, new):
    was, to = ({sid: k + 1 for k, sp in enumerate(r["sprints"]) for sid in sp} for r in (cur, new))
    order = [sid for sp in new["sprints"] + cur["sprints"] for sid in sp]
    return [{"step": sid, "from": was.get(sid, 4), "to": to.get(sid, 4)} for sid in dict.fromkeys(order) if was.get(sid, 4) != to.get(sid, 4)]


def plain(rec):
    return {k: v for k, v in rec.items() if not k.startswith("_")}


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
        if self.s.get("reports", "v1") is None:
            self.s.put("reports", "v1", {"version": 1, "at": "Mon 7 Dec 08:00", "roadmap": self.published()["roadmap"], "why": "the audit as published"})
        for k, v in DEFAULT_SETTINGS.items():
            if self.s.setting(k) is None:
                self.s.set_setting(k, v)
        if self.s.get("schedule", "weekly") is None and self._due():   # measuring starts at the next due time, not in the past
            self.s.put("schedule", "weekly", {"week": monday(self.s.clock())})
        self.jobs.handler("ship.verify")(lambda p, j: self._verify(p))
        self.jobs.handler("metrics.pull")(lambda p, j: self._pull(p))
        self.jobs.handler("volume.check")(lambda p, j: self._count(p))
        self.jobs.handler("report.issue")(lambda p, j: self._issue(p))
        self.jobs.handler("notify")(lambda p, j: self.adapters["Email"].call("send", to=p.get("to") or self.s.setting("report_to"), subject=p["subject"], text=p["text"]))

    # ---------------------------------------------------------------- state: all of it is in the store, so a restart loses nothing
    @property
    def reports(self):
        return sorted((plain(r) for r in self.s.list("reports")), key=lambda r: r["version"])

    @property
    def measured(self):
        """step id -> {"volume": n, "since": week}: volumes the client's systems confirmed."""
        return {m["step"]: {"volume": m["volume"], "since": m["since"]} for m in self.s.list("measured") if m["_status"] != "cleared"}

    def current(self):
        """The roadmap in force: the latest approved re-plan, even while its report is still being sent."""
        approved = [r for r in self.s.list("replans", status="approved")]
        return max(approved, key=lambda r: int(r["id"].split("-")[1]))["to"] if approved else self.reports[-1]["roadmap"]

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
        s = next((s for s in (plan or self.plan())["steps"] if s["id"] == sid), None)
        if s is None:
            raise KeyError(sid)
        return s

    def source_of(self, sid):
        """Who gave the report's volume for a step."""
        s = self.step(sid, self.published())
        c = s["confirmed"]["volume"]
        if c is True:
            return f"quoted in {s['volume_source']['source']}"
        return {"rita": "confirmed by Rita Ames, the client", "alex": "Alex Morgan's assumption"}.get(c, str(c))

    # ---------------------------------------------------------------- shipping
    def ship(self, user, sid, external_id):
        self._require(user, "step.ship")
        if not isinstance(external_id, str) or not EXTERNAL_ID.fullmatch(external_id):
            raise ValueError("Give the id of the scenario or agent: letters, digits and . _ : - only")
        s = self.step(sid)
        if s["score"]["pick"] == "leave":
            raise ValueError(f"{sid} is left as it is in the report")
        sprint = next((k for k, sp in enumerate(self.current()["sprints"]) if sid in sp), None)
        if sprint is None:
            raise ValueError(f"{sid} is not on the roadmap")
        with self.s.tx():
            old, n = self.s.get("live", sid), 1
            if old:
                n = old.get("check", 1) + 1
                job = self.jobs.get(old["job"]) if old.get("job") else None
                if old["external_id"] == external_id and (old["_status"] == "live" or (job and job["status"] in ("queued", "retry", "running"))):
                    return {"id": old.get("job"), "status": old["_status"], "duplicate": True}
            other = next((r for r in self.s.list("live") if r["external_id"] == external_id and r["step"] != sid), None)
            if other:
                raise ValueError(f"{external_id} is already counted for {other['step']} ({other['name']}). Its runs would be counted twice.")
            rec = {"step": sid, "name": s["name"], "pick": s["score"]["pick"], "platform": PLATFORM[s["score"]["pick"]],
                   "external_id": external_id, "shipped_by": user, "shipped_at": fmt(self.s.clock()), "sprint": sprint + 1, "check": n}
            job = self.jobs.enqueue("ship.verify", {"step": sid, "external_id": external_id}, key=f"verify:{sid}:{external_id}" + (f":{n}" if n > 1 else ""))
            self.s.put("live", sid, dict(rec, job=job["id"]), status="checking")
            self.audit.record(user, "step.shipped", sid, {"external_id": external_id}, USERS[user]["role"])
        return job

    def _verify(self, p):
        rec = self.s.get("live", p["step"])
        if p.get("external_id", rec["external_id"]) != rec["external_id"]:
            return {"live": False, "replaced_by": rec["external_id"]}
        r = self.adapters[rec["platform"]].call("get", id=rec["external_id"])
        if not r.get("active", True):
            raise Permanent(f"{rec['external_id']} is not switched on")
        with self.s.tx():
            self.s.put("live", p["step"], plain(rec), status="live", expect_version=rec["_version"])
            if rec["_status"] != "live":
                self.audit.record("system", "step.live", p["step"], {"external_id": rec["external_id"]})
        return {"live": True}

    # ---------------------------------------------------------------- weekly measurements
    def weekly(self):
        """Monday morning: one job per live automation and one per countable planned step."""
        wk = monday(self.s.clock())
        for rec in self.s.list("live", status="live"):
            self.jobs.enqueue("metrics.pull", {"step": rec["step"], "week": wk}, key=f"pull:{rec['step']}:{wk}")
        live = {r["step"] for r in self.s.list("live")}
        for sid in COUNTABLE:
            if sid not in live:
                self.jobs.enqueue("volume.check", {"step": sid, "week": wk}, key=f"count:{sid}:{wk}")

    def _due(self):
        t = time.gmtime(self.s.clock())
        return (t.tm_wday, t.tm_hour) >= (DAYS.index(self.s.setting("measure_weekday")), int(self.s.setting("measure_hour")))

    def tick(self):
        """Called by the worker: queue this week's measurements once their day and hour have come.
        A service that was down at the time catches up when it is back."""
        wk = monday(self.s.clock())
        if self._due() and (self.s.get("schedule", "weekly") or {}).get("week") != wk:
            with self.s.tx():
                self.weekly()
                self.s.put("schedule", "weekly", {"week": wk})
            return True
        return False

    def _pull(self, p):
        rec = self.s.get("live", p["step"])
        s = self.step(p["step"])
        r = self.adapters[rec["platform"]].call("runs", id=rec["external_id"], week=p["week"])
        items, exc = r["items"], r["exceptions"]
        if not (number(items) and number(exc) and 0 <= exc <= items):
            raise Permanent(f"the {rec['platform']} run log doesn't add up: {items} items, {exc} exceptions")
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
        else:
            self._unflag(p["step"], "exceptions")
        return row

    def _count(self, p):
        system, what = COUNTABLE[p["step"]]
        r = self.adapters[system].call("count", what=what, week=p["week"])
        if not (number(r["count"]) and r["count"] >= 0):
            raise Permanent(f"{system} returned {r['count']!r}, not a count")
        self.s.put("counts", f"{p['step']}:{p['week']}", {"step": p["step"], "week": p["week"], "system": system, "what": what, "count": r["count"]})
        self._compare(p["step"], r["count"] * WEEKS, p["week"], system)
        return r

    def _compare(self, sid, monthly, wk, where):
        report = self.step(sid, self.published())["volume"]
        tol, need = float(self.s.setting("tolerance")), int(self.s.setting("weeks_to_confirm"))
        with self.s.tx():
            hist = self.s.get("deviations", sid) or {"step": sid, "weeks": []}
            weeks = sorted([w for w in hist["weeks"] if w["week"] != wk] + [{"week": wk, "monthly": round(monthly), "off": round((monthly - report) / report, 2)}],
                           key=lambda w: w["week"])
            self.s.put("deviations", sid, {"step": sid, "report": report, "source": self.source_of(sid), "where": where, "weeks": weeks})
            recent = weeks[-need:]
            days = [calendar.timegm(time.strptime(w["week"], "%Y-%m-%d")) // 86400 for w in recent]
            in_a_row = len(recent) == need and all(b - a == 7 for a, b in zip(days, days[1:]))
            if in_a_row and all(abs(w["off"]) > tol and (w["off"] > 0) == (recent[-1]["off"] > 0) for w in recent):
                avg = round(sum(w["monthly"] for w in recent) / need)
                if avg > 0 and self.measured.get(sid, {}).get("volume") != avg:
                    self.s.put("measured", sid, {"step": sid, "volume": avg, "since": recent[-1]["week"]})
                    self._flag(sid, "volume", f"the report says {report} a month, {self.source_of(sid)}; {where} shows about {avg}", wk,
                               {"report": report, "measured": avg})
                    self._replan(wk)
            elif in_a_row and sid in self.measured and all(abs(w["off"]) <= tol for w in recent):   # the report's number was right after all
                self.s.put("measured", sid, {"step": sid, "volume": self.measured[sid]["volume"], "since": recent[-1]["week"]}, status="cleared")
                self._unflag(sid, "volume")
                self._replan(wk)

    def _unflag(self, sid, kind):
        f = self.s.get("flags", f"{sid}:{kind}")
        if f and f["_status"] == "open":
            self.s.put("flags", f["id"], plain(f), status="closed")
            self.audit.record("measure", "flag.closed", sid, {"kind": kind})

    def _flag(self, sid, kind, text, wk, detail):
        fid = f"{sid}:{kind}"
        old = self.s.get("flags", fid)
        known = old and old["_status"] == "open"   # the same problem, with this week's numbers
        self.s.put("flags", fid, {"id": fid, "step": sid, "kind": kind, "text": text, "week": old["week"] if known else wk, **detail}, status="open")
        if known:
            return
        self.audit.record("measure", "flag", sid, {"kind": kind, "why": text})

    # ---------------------------------------------------------------- re-plan and new report
    def _replan(self, wk):
        cur, new = self.current(), audit.roadmap(self.plan()["steps"], self.e.settings, self._shipped(), self._sprint())
        waiting = [r for r in self.s.list("replans") if r["_status"] in ("proposed", "sent")]
        if waiting and same(waiting[-1]["to"], new):
            return
        if same(cur, new):
            for r in waiting:
                self._supersede(r)
            return
        self._propose("measure", wk, cur, new, moves(cur, new))

    def _shipped(self):
        """step id -> the sprint it was built in. A re-plan can't move these."""
        return {r["step"]: r["sprint"] - 1 for r in self.s.list("live")}

    def _sprint(self):
        """The sprint that is open now; the ones before it are over."""
        return min(2, max(0, int((self.s.clock() - T0) // (30 * 86400))))

    def _supersede(self, r):
        """Newer numbers or a newer plan replace a proposal nobody has approved."""
        self.s.put("replans", r["id"], plain(r), status="superseded", expect_version=r["_version"])
        self.audit.record("measure", "replan.superseded", r["id"], {})

    def _propose(self, who, wk, cur, new, moves, **extra):
        for r in self.s.list("replans"):
            if r["_status"] in ("proposed", "sent"):
                self._supersede(r)
        pid = f"RP-{len(self.s.list('replans')) + 1}"
        steps = self.plan()["steps"]
        self.s.put("replans", pid, {"id": pid, "week": wk, "from": cur, "to": new, "moves": moves,
                                    "because": [{"step": sid, "volume": m["volume"], "value": audit.steps_by(steps, sid)["score"]["value"]} for sid, m in self.measured.items()],
                                    "sent_by": None, "approved_by": None, **extra}, status="proposed")
        self.audit.record(who, "replan.proposed", pid, {"moves": moves}, USERS.get(who, {}).get("role"))
        return pid

    # ---------------------------------------------------------------- scenarios on the measured numbers
    def _rescope(self, given):
        """A scenario for what is still to come: shipped steps stay where they are, past sprints are closed."""
        given = given or {}
        if not isinstance(given, dict) or set(given) & {"from"} or not isinstance(given.get("pins", {}), dict):
            raise planner.BadScenario("Unknown scenario field.")
        live = self._shipped()
        steps = self.plan()["steps"]
        ids = {s["id"] for s in planner.candidates(steps)}
        now = self._sprint()
        fixed = {sid: k for sid, k in live.items() if sid in ids}
        if any(sid in given.get("pins", {}) and given["pins"][sid] != k for sid, k in fixed.items()):
            raise planner.BadScenario("A step that has shipped can't be moved.")
        early = [sid for sid, k in given.get("pins", {}).items() if k in (0, 1, 2) and not isinstance(k, bool) and k < now and sid not in fixed]
        if early:
            raise planner.BadScenario(f"{early[0]} can't be planned in a sprint that is over.")
        return steps, {**given, "from": now, "pins": {**given.get("pins", {}), **fixed}}

    def explore(self, user, given):
        """The best plan for a scenario, how sure it is, which numbers matter and where work will queue."""
        self._require(user, "read")
        steps, given = self._rescope(given)
        p = planner.plan(steps, self.e.settings, given)
        st, h = {**self.e.settings, "sprint_days": p["scenario"]["sprint_days"]}, p["scenario"]["horizon"]
        now = planner.evaluate(steps, self.current()["sprints"], st, p["scenario"])
        return {"plan": p, "in_use": now, "risk": ranges.simulate(steps, p["sprints"], st, h), "sensitivity": ranges.sensitivity(steps, p["sprints"], st, h),
                "stages": flow.stages(steps, st, p["sprints"])}

    def propose_scenario(self, user, given):
        """Turn a scenario into a re-plan. It still has to be sent by the consultant and approved by the client."""
        self._require(user, "replan.send")
        steps, given = self._rescope(given)
        p = planner.plan(steps, self.e.settings, given)
        if not p["feasible"]:
            raise planner.BadScenario("No plan fits those limits.")
        cur = self.current()
        new = {"sprints": p["sprints"], "used": p["used"], "later": [r["step"] for r in p["left_out"]]}
        for sid, k in self._shipped().items():   # live, but no longer worth building: it is still live
            if not any(sid in sp for sp in new["sprints"]):
                new["sprints"][k].append(sid)
                new["used"][k] += self.step(sid)["score"]["days"]
                new["later"] = [x for x in new["later"] if x != sid]
        if same(cur, new):
            raise planner.BadScenario("That is the plan already in use.")
        with self.s.tx():
            pid = self._propose(user, monday(self.s.clock()), cur, new, moves(cur, new), scenario=p["scenario"], net=p["net"])
        return self.s.get("replans", pid)

    def csv(self):
        return export.opportunities(self.plan()["steps"], self.current()["sprints"])

    def blueprint(self, sid):
        """How to build one step, on the numbers measured so far."""
        p = self.plan()
        return blueprint.build(self.step(sid, p), p["steps"], self.e.settings)

    def _open_replan(self, user, perm, pid, needs):
        r = self.s.get("replans", pid)
        if r is None:
            raise KeyError(pid)
        if r["_status"] != needs:
            if perm == "replan.approve" and r["_status"] == "proposed":
                self._refuse(user, perm, f"{pid} has not been sent by the consultant yet")
            raise Conflict(f"{pid} is already {r['_status']}")
        for sid, k in self._shipped().items():
            if sid not in r["to"]["sprints"][k]:
                self._supersede(r)
                raise Conflict(f"{sid} has gone live since {pid} was proposed, so {pid} no longer applies.")
        return r

    def send_replan(self, user, pid):
        self._require(user, "replan.send")
        r = self._open_replan(user, "replan.send", pid, "proposed")
        out = dict(plain(r), sent_by=user, sent_at=fmt(self.s.clock()))
        with self.s.tx():
            self.s.put("replans", pid, out, status="sent", expect_version=r["_version"])
            self.audit.record(user, "replan.sent", pid, {}, USERS[user]["role"])
            self.jobs.enqueue("notify", {"subject": f"Re-plan {pid} for your approval", "text": "; ".join(f"{m['step']}: {days(m['from'])} to {days(m['to'])}" for m in r["moves"])},
                              key=f"notify:replan:{pid}")
        return out

    def approve_replan(self, user, pid):
        self._require(user, "replan.approve")
        r = self._open_replan(user, "replan.approve", pid, "sent")
        out = dict(plain(r), approved_by=user, approved_at=fmt(self.s.clock()))
        with self.s.tx():
            self.s.put("replans", pid, out, status="approved", expect_version=r["_version"])
            self.audit.record(user, "replan.approved", pid, {}, USERS[user]["role"])
            self.jobs.enqueue("report.issue", {"replan": pid}, key=f"report:{pid}")
        return out

    def _issue(self, p):
        """Emails the new version, then records it. A crash between the two sends the email again with the
        same key, so the mail provider can drop the copy."""
        done = next((x for x in self.reports if x.get("replan") == p["replan"]), None)
        if done:
            return {"version": done["version"], "duplicate": True}
        newer = [x["id"] for x in self.s.list("replans", status="approved") if int(x["id"].split("-")[1]) > int(p["replan"].split("-")[1])]
        if newer:   # approved while this email was failing; that report is the one that counts
            return {"replaced_by": newer[-1]}
        r, v = self.s.get("replans", p["replan"]), self.reports[-1]["version"] + 1
        self.adapters["Email"].call("send", to=self.s.setting("report_to"), subject=f"Halden roadmap, version {v}", key=f"report:{p['replan']}",
                                    text="The remaining sprints follow the plan you approved." if r.get("scenario") else
                                    "Measured volumes replace the estimates they disproved; the remaining sprints are re-ordered.")
        with self.s.tx():
            self.s.put("reports", f"v{v}", {"version": v, "at": fmt(self.s.clock()), "roadmap": r["to"], "replan": p["replan"],
                                            "why": f"re-plan {p['replan']} approved by {USERS[r['approved_by']]['name']}"})
            self.audit.record("system", "report.issued", f"v{v}", {"replan": p["replan"]})
        return {"version": v}

    # ---------------------------------------------------------------- settings, errors, views
    def update_setting(self, user, key, value):
        self._require(user, "settings.edit")
        if key not in DEFAULT_SETTINGS:
            raise KeyError(key)
        ok, rule = SETTING_RULES[key]
        if not ok(value):
            raise ValueError(rule)
        with self.s.tx():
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
            ws = sorted((w for w in self.s.list("weeks", limit=-1) if w["step"] == rec["step"]), key=lambda w: w["week"])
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
        except (Forbidden, Conflict, KeyError, ValueError) as e:
            log.info("refused", extra={"ctx": {"action": fn.__name__, "why": str(e)}})

    def until(ts):
        while clock[0] < ts:
            svc.jobs.run_due()
            t = time.gmtime(clock[0])
            if t.tm_wday == 0 and t.tm_min == 0:
                svc.tick()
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
        "flags": sorted(svc.s.list("flags", status="open"), key=lambda f: f["week"]), "replans": svc.s.list("replans"), "reports": svc.reports,
        "counts": svc.jobs.counts(), "kinds": {k: sum(1 for j in jobs if j["kind"] == k) for k in sorted({j["kind"] for j in jobs})},
        "jobs": [{"id": j["id"], "kind": j["kind"], "key": j["idempotency_key"], "status": j["status"], "attempts": j["attempts"],
                  "error": j["last_error"], "at": fmt(j["created_at"])} for j in jobs if j["attempts"] > 1 or j["kind"] in ("ship.verify", "report.issue", "notify")],
        "incidents": [dict(e, at=fmt(e["at"])) for e in svc.audit.entries(limit=500) if e["action"] in ("job.dead", "job.retry", "job.drop")][::-1],
        "audit": [dict(e, at=fmt(e["at"])) for e in svc.audit.entries(limit=200)], "verify": svc.audit.verify(),
        "matrix": svc.roles.matrix(), "integrations": svc.integrations(),
        "settings": {k: svc.s.setting(k) for k in DEFAULT_SETTINGS},
    }
