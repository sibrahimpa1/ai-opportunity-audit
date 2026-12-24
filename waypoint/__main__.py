"""python -m waypoint demo | service | eval | site | token USER [HOURS]"""
import json
import os
import sys

from . import audit, evals
from .data import CLIENT, PICKS
from .engagement import Engagement


def demo():
    e = Engagement()
    a = e.audit()
    print(f"Audit: {CLIENT['name']} ({CLIENT['what']})\n")
    for s in a["steps"]:
        sc = s["score"]
        print(f"{s['id']:<5} {s['name'][:46]:<46} {PICKS[sc['pick']]['label']:<30} {sc['hours']:>5}h/mo  ${sc['value']:>6,}/yr  {sc['risk']}")
        for p in s["problems"]:
            print(f"        {p['level']}: {p['text']}")
    print("\nThe consultant fixes what the checks found, and the client confirms the estimates:")
    e.use_source("S-03", "SOP-1", 4, "alex")
    e.set_number("S-07", "volume", 60, "alex")
    for sid in ("S-02", "S-04", "S-05", "S-11", "S-12"):
        e.confirm(sid, "rita")
    a = e.audit()
    for k, sp in enumerate(a["roadmap"]["sprints"]):
        print(f"  Days {k * 30 + 1}-{(k + 1) * 30}: " + ", ".join(sp))
    print("  Later:", ", ".join(a["roadmap"]["later"]) or "nothing")
    print("Published:", e.publish("alex"))
    r = evals.run()
    print(f"\nEvals: planted mistakes {'all caught' if all(p['caught'] for p in r['planted']) else 'MISSED'}; "
          f"false alarms {'none' if not r['false_alarms'] else r['false_alarms']}; guardrails {'hold' if all(r['guards'].values()) else 'FAIL'}")
    return 0 if r["ok"] else 1


def main(argv):
    cmd = argv[0] if argv else "demo"
    if cmd == "demo":
        return demo()
    if cmd == "service":
        from .service import demo_run
        svc = demo_run()
        print("\nLive automations, measured against the published business case:")
        for b in svc.benefits():
            print(f"  {b['step']} {b['name'][:44]:<44} {b['measured_month']:>5} h/mo measured, {b['forecast_month']:>5} forecast")
        print("Flags:")
        for f in sorted(svc.s.list("flags"), key=lambda f: f["week"]):
            print(f"  {f['step']} week of {f['week']}: {f['text']}")
        for r in svc.reports:
            print(f"Report v{r['version']} ({r['at']}, {r['why']}): " + " | ".join(", ".join(sp) for sp in r["roadmap"]["sprints"]))
        print("Audit chain:", "intact" if svc.audit.verify()["ok"] else "BROKEN", "· jobs:", svc.jobs.counts())
        return 0
    if cmd == "eval":
        r = evals.run()
        print(json.dumps(r, indent=1))
        return 0 if r["ok"] else 1
    if cmd == "site":
        from . import sitebuild
        print("wrote", sitebuild.build())
        return 0
    if cmd == "token" and len(argv) > 1:
        from .platform.auth import sign
        from .service import USERS
        if argv[1] not in USERS:
            print("Users: " + ", ".join(USERS))
            return 2
        print(sign(os.environ.get("WAYPOINT_SECRET", ""), argv[1], float(argv[2]) if len(argv) > 2 else 8))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
