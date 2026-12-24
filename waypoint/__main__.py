"""python -m waypoint demo | plan [LIMIT=VALUE ...] | blueprint STEP [FILE] | service | eval | site | token USER [HOURS]

plan limits: budget=20000 sprint_days=12 max_risk=low|medium|high team_limit=2 stance=expected|cautious horizon=12|24|36"""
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


def plan(args):
    from . import flow, planner, ranges
    from .service import published_engagement
    given = {}
    for a in args:
        k, _, v = a.partition("=")
        given[k] = float(v) if v.replace(".", "", 1).isdigit() and "." in v else int(v) if v.isdigit() else v
    e = published_engagement()
    steps, name = e.audit()["steps"], {}
    name = {s["id"]: s["name"] for s in steps}
    try:
        p = planner.plan(steps, e.settings, given)
    except planner.BadScenario as err:
        print(err)
        return 2
    if not p["feasible"]:
        print("No plan fits those limits.")
        return 1
    st, h = {**e.settings, "sprint_days": p["scenario"]["sprint_days"]}, p["scenario"]["horizon"]
    for k, sp in enumerate(p["sprints"]):
        print(f"Days {k * 30 + 1}-{k * 30 + 30}: " + ("; ".join(f"{i} {name[i]}" for i in sp) or "nothing"))
    r = ranges.simulate(steps, p["sprints"], st, h)
    print(f"\nBuild ${p['cost']:,}. Returns ${p['net']:,} net over {h} months; 8 in 10 runs land between ${r['p10']:,} and ${r['p90']:,}.")
    print("\nLeft out:")
    for o in p["left_out"]:
        why = {"return": f"doesn't pay back in {h} months", "risk": "over the risk limit", "out": "kept out", "fit": "doesn't fit the limits", "room": f"adding it costs ${o['loss'] or 0:,} elsewhere"}[o["why"]]
        print(f"  {o['step']} {name[o['step']]}: {why}")
    print("\nNumbers that could change the plan:")
    for x in ranges.sensitivity(steps, p["sprints"], st, h):
        if x["flips"]:
            print(f"  {', '.join(x['steps'])} {x['kind']}: {x['value']} now, breaks even at {x['breakeven']}, could be {x['lo']:.0f} to {x['hi']:.0f}")
    print("\nBusiest role:")
    for label, x in zip(("today", "after day 30", "after day 60", "after day 90"), flow.stages(steps, st, p["sprints"])):
        top = next(r for r in x["roles"] if r["role"] == x["bottleneck"])
        print(f"  {label}: {top['role']}, {top['use']}% of {top['hours']} hours")
    return 0


def main(argv):
    cmd = argv[0] if argv else "demo"
    if cmd == "demo":
        return demo()
    if cmd == "plan":
        return plan(argv[1:])
    if cmd == "blueprint" and len(argv) > 1:
        from . import blueprint
        from .service import published_engagement
        e = published_engagement()
        steps = e.audit()["steps"]
        s = next((s for s in steps if s["id"] == argv[1]), None)
        try:
            b = blueprint.build(s, steps, e.settings) if s else None
        except blueprint.NotBuildable as err:
            print(err)
            return 1
        if b is None:
            print("Steps: " + ", ".join(s["id"] for s in steps))
            return 2
        print(f"{b['step']} {b['name']}\n" + "\n".join(f"  {i + 1}. {f['title']}" for i, f in enumerate(b["flow"])) + "\nBefore it goes live:\n" + "\n".join(f"  - {c}" for c in b["checks"]))
        if len(argv) > 2:
            with open(argv[2], "w", encoding="utf-8") as out:
                json.dump(b["workflow"], out, indent=2, ensure_ascii=False)
            print("wrote", argv[2])
        return 0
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
