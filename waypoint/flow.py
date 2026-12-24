"""How work queues for people, today and after each sprint: a discrete-event simulation of the process map.
Each role is one queue with the hours it really has for this work. Items arrive spread over the month, or in
a batch when the sources say so. A built step passes most items without a person; the rest still wait for
one. The same random arrivals run through every stage, so a difference comes from the plan, not from luck."""
import heapq

from .data import ARRIVALS, PICKS
from .ranges import Rng

DAYS, MONTHS, RUNS, SEED = 21, 4, 6, 71207
CASES = 4000                # at most this many cases a stream; above it one case stands for several
MONTH = DAYS * 480          # working minutes in a month
MANUAL = 160                # hours a month for a role nobody gave hours for


def person_minutes(step, built):
    """(share of items a person still handles, share of the minutes it takes them)."""
    if not built or step["score"]["pick"] == "leave":
        return 1.0, 1.0
    left = 1 - PICKS[step["score"]["pick"]]["share"]
    return (1.0, left) if step["score"]["pick"] == "assist" else (left, 1.0)


def streams(steps):
    """Steps joined by `after` form one stream, except where a step has its own trigger."""
    live = [s for s in steps if not s.get("excluded")]
    ids, group = {s["id"] for s in live}, {}
    before = {s["id"]: [d for d in s.get("after", []) if d in ids and s["id"] not in ARRIVALS] for s in live}
    for s in live:
        group[s["id"]] = s["id"]
    for _ in live:
        for s in live:
            for d in before[s["id"]]:
                g = min(group[s["id"]], group[d])
                group[s["id"]] = group[d] = g
    out = []
    for g in sorted(set(group.values())):
        S = [s for s in live if group[s["id"]] == g]
        out.append({"id": g, "steps": S, "cases": max(s["volume"] for s in S), "before": {s["id"]: before[s["id"]] for s in S}, "batch": ARRIVALS.get(g, "spread")})
    return out


def run(steps, settings, built=()):
    """One stage of the plan: `built` holds the ids of the steps that are live."""
    built, S = set(built), streams(steps)
    lanes = []
    for s in steps:
        if not s.get("excluded") and s["lane"] not in lanes:
            lanes.append(s["lane"])
    hours = {n: settings.get("staff", {}).get(n) or MANUAL for n in lanes}
    load = {n: 0.0 for n in lanes}
    for st in S:
        for s in st["steps"]:
            part, mins = person_minutes(s, s["id"] in built)
            load[s["lane"]] += s["volume"] * part * s["minutes"] * mins / 60
    waits, leads, stops = {s["id"]: [] for st in S for s in st["steps"]}, {st["id"]: [] for st in S}, {st["id"]: 0 for st in S}
    lane_waits = {n: [] for n in lanes}
    for r in range(RUNS):
        rng, heap, seq, free, cases = Rng(SEED + r), [], 0, {n: 0.0 for n in lanes}, []
        for st in S:
            real = max(1, round(st["cases"] * MONTHS))
            n = min(real, CASES)
            for i in range(n):
                u = rng()
                if st["batch"] == "monthly":
                    t = float(i * MONTHS // n * MONTH)
                elif st["batch"] == "weekly":
                    t = float(int(u * MONTHS * 4) * MONTH / 4)
                else:
                    t = (i + u) * MONTHS * MONTH / n
                c = {"st": st, "stands": real / n, "t": t, "left": {}, "end": t, "todo": 0, "steps": {}, "month": int(t / MONTH)}
                for s in st["steps"]:
                    here, person, size = rng() < s["volume"] / st["cases"], rng(), 0.5 + rng()
                    if here:
                        c["steps"][s["id"]] = (s, person, size)
                c["todo"] = len(c["steps"])
                for sid in c["steps"]:
                    c["left"][sid] = sum(1 for d in st["before"][sid] if d in c["steps"])
                cases.append(c)
                for sid in c["steps"]:
                    if c["left"][sid] == 0:
                        heapq.heappush(heap, (t, seq, len(cases) - 1, sid))
                        seq += 1
        while heap:
            t, _, ci, sid = heapq.heappop(heap)
            c = cases[ci]
            s, person, size = c["steps"][sid]
            part, mins = person_minutes(s, sid in built)
            counted = c["month"] >= 1   # the first month only fills the queues
            end = t
            if person < part:
                lane = s["lane"]
                start = max(t, free[lane])
                end = free[lane] = start + s["minutes"] * mins * size * (MONTH / 60) / hours[lane] * c["stands"]
                if counted:
                    waits[sid].append(start - t)
                    lane_waits[lane].append(start - t)
                    stops[c["st"]["id"]] += 1
            elif counted:
                waits[sid].append(0.0)
            c["end"] = max(c["end"], end)
            c["todo"] -= 1
            if c["todo"] == 0 and counted:
                leads[c["st"]["id"]].append(c["end"] - c["t"])
            for nxt in c["steps"]:
                if sid in c["st"]["before"][nxt]:
                    c["left"][nxt] -= 1
                    if c["left"][nxt] == 0:
                        heapq.heappush(heap, (max(c["end"], end), seq, ci, nxt))
                        seq += 1

    def q(xs, f):
        xs = sorted(xs)
        return round(xs[int(f * (len(xs) - 1))] / 48) / 10 if xs else 0.0   # working days, one decimal
    roles = [{"role": n, "hours": hours[n], "load": round(load[n] * 10) / 10, "use": round(load[n] * 100 / hours[n]), "wait": q(lane_waits[n], 0.5), "wait90": q(lane_waits[n], 0.9)} for n in lanes]
    top = max(roles, key=lambda x: (x["use"], -lanes.index(x["role"]))) if roles else None
    return {"roles": roles, "bottleneck": top["role"] if top else None, "steps": {k: {"wait": q(v, 0.5), "wait90": q(v, 0.9)} for k, v in waits.items()},
            "streams": [{"id": st["id"], "steps": [s["id"] for s in st["steps"]], "lead": q(leads[st["id"]], 0.5), "lead90": q(leads[st["id"]], 0.9),
                         "stops": round(stops[st["id"]] * 10 / max(1, len(leads[st["id"]]))) / 10} for st in S]}


def stages(steps, settings, sprints):
    """Today, then after each sprint of the plan."""
    built, out = [], [run(steps, settings)]
    for sp in sprints:
        built = built + list(sp)
        out.append(run(steps, settings, built))
    return out
