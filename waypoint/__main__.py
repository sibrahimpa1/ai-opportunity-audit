"""python -m waypoint demo | eval | site"""
import json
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
    if cmd == "eval":
        r = evals.run()
        print(json.dumps(r, indent=1))
        return 0 if r["ok"] else 1
    if cmd == "site":
        from . import sitebuild
        print("wrote", sitebuild.build())
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
