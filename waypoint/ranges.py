"""How sure each number is, and what that does to the plan. A number's range comes from where it came
from: measured, quoted, quoted with an "about", confirmed by the client, assumed, or not settled. The
consultant or the client can replace a range with their own. Two steps that quote the same line share one
number, so they move together. web/engine.js gives the same answers; tests/test_parity.py checks it."""
import math

from .data import PEOPLE, PICKS

SPREAD = {   # what is believable below and above a number, by where it came from
    "measured": (0.95, 1.05), "quoted": (0.9, 1.1), "hedged": (0.8, 1.25), "client": (0.85, 1.15), "assumed": (0.6, 1.6), "estimate": (0.5, 2.0),
}
RATE = (0.9, 1.15)
BUILT = ("workflow", "agent", "assist")
DRAWS, SEED = 2000, 20261207


class Rng:
    """mulberry32: small, seedable and exactly the same in Python and JavaScript."""

    def __init__(self, seed):
        self.a = seed & 0xFFFFFFFF

    def __call__(self):
        self.a = (self.a + 0x6D2B79F5) & 0xFFFFFFFF
        t = self.a
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296


def triangular(u, lo, mode, hi):
    if hi <= lo:
        return mode
    if u < (mode - lo) / (hi - lo):
        return lo + math.sqrt(u * (hi - lo) * (mode - lo))
    return hi - math.sqrt((1 - u) * (hi - lo) * (hi - mode))


def basis(step, kind):
    c = step["confirmed"][kind]
    if c is True:
        return "hedged" if step.get("hedged", {}).get(kind) else "quoted"
    if not c:
        return "estimate"
    who = PEOPLE.get(c)
    return "measured" if who is None else "client" if who["role"] == "client" else "assumed"


def span(step, kind):
    """(low, expected, high) for a step's volume or minutes."""
    v, own = step[kind], step.get("range", {}).get(kind)
    if own:
        return min(own[0], v), v, max(own[1], v)
    lo, hi = SPREAD[basis(step, kind)]
    return v * lo, v, v * hi


def assumptions(steps):
    """Every number the given steps rest on. Steps that quote the same line for the same number share it."""
    out, by = [], {}
    for s in steps:
        for kind in ("volume", "minutes"):
            ref = s.get(kind + "_source") if s["confirmed"][kind] is True and not s.get("range", {}).get(kind) else None
            key = f"{kind}:{ref['source']}:{ref['line']}:{s[kind]}" if ref else f"{kind}:{s['id']}"
            if key in by:
                by[key]["steps"].append(s["id"])
                continue
            lo, v, hi = span(s, kind)
            by[key] = {"key": key, "kind": kind, "steps": [s["id"]], "lo": lo, "value": v, "hi": hi, "basis": "range" if s.get("range", {}).get(kind) else basis(s, kind)}
            out.append(by[key])
    return out


def net(step, sprint, horizon, settings, volume=None, minutes=None, share=None, rate=None, overrun=1.0, slip=0.0):
    """What one step returns by the end of the horizon, after its build and running costs, when it ships at the end of its sprint."""
    P = PICKS[step["score"]["pick"]]
    v, m = step["volume"] if volume is None else volume, step["minutes"] if minutes is None else minutes
    months = max(0.0, horizon - (sprint + 1) - slip)
    gain = v * m / 60 * (P["share"] if share is None else share) * (settings["loaded_rate"] if rate is None else rate)
    run = P.get("run_year", 0) / 12 + P.get("run_per_item", 0) * v
    return (gain - run) * months - step["score"]["days"] * overrun * settings["day_rate"]


def simulate(steps, sprints, settings, horizon=12, draws=DRAWS, seed=SEED):
    """Monte Carlo over every number at once: how much the plan returns by the end of the horizon, and how
    likely it is to have paid for itself. Building late costs money and moves the savings later."""
    by = {s["id"]: s for s in steps}
    plan = [(by[sid], k) for k, sp in enumerate(sprints) for sid in sp]
    if not plan:
        return {"p10": 0, "p50": 0, "p90": 0, "mean": 0, "positive": 0, "hist": []}
    A = assumptions([s for s, _ in plan])
    where = {(sid, a["kind"]): i for i, a in enumerate(A) for sid in a["steps"]}
    r, nets = Rng(seed), []
    for _ in range(draws):
        rate = settings["loaded_rate"] * triangular(r(), RATE[0], 1.0, RATE[1])
        late = r()
        share, over = {}, {}
        for p in BUILT:
            lo, hi = PICKS[p]["share_range"]
            share[p] = triangular(r(), lo, PICKS[p]["share"], hi)
            over[p] = triangular(late, PICKS[p]["days_range"][0], 1.0, PICKS[p]["days_range"][1])
        x = [triangular(r(), a["lo"], a["value"], a["hi"]) for a in A]
        slip = [0.0, 0.0, 0.0]
        for s, k in plan:
            extra = s["score"]["days"] * (over[s["score"]["pick"]] - 1) / settings["sprint_days"]
            for j in range(k, 3):
                slip[j] += extra
        total = 0.0
        for s, k in plan:
            p = s["score"]["pick"]
            total += net(s, k, horizon, settings, x[where[(s["id"], "volume")]], x[where[(s["id"], "minutes")]], share[p], rate, over[p], max(0.0, slip[k]))
        nets.append(total)
    ahead = sum(1 for n in nets if n > 0)
    mean = sum_in_order(nets) / draws
    nets.sort()

    def q(f):
        return round(nets[int(f * (draws - 1))])
    lo, hi, bins = nets[0], nets[-1], 24
    width = (hi - lo) / bins or 1.0
    counts = [0] * bins
    for n in nets:
        counts[min(bins - 1, int((n - lo) / width))] += 1
    return {"p10": q(0.1), "p50": q(0.5), "p90": q(0.9), "mean": round(mean), "positive": round(ahead * 100 / draws),
            "hist": [{"from": round(lo + i * width), "n": c} for i, c in enumerate(counts)]}


def sum_in_order(xs):
    """Plain left-to-right addition: Python 3.12+ sum() compensates for rounding and JavaScript doesn't."""
    t = 0.0
    for x in xs:
        t += x
    return t


def sensitivity(steps, sprints, settings, horizon=12):
    """Each assumption moved from its low to its high end, the rest as expected. `flips` means the step stops
    paying for itself, or starts to, inside the believable range: the numbers worth checking first."""
    from .planner import candidates
    by = {s["id"]: s for s in steps}
    at = {sid: k for k, sp in enumerate(sprints) for sid in sp}
    cand = candidates(steps)
    rows = []

    def row(key, kind, ids, lo, value, hi, basis_, f, breakeven=None):
        a, b = f(lo), f(hi)
        in_plan = any(i in at for i in ids)
        low, high = min(a, b), max(a, b)
        flips = low < 0 < high if kind in ("volume", "minutes") else False
        rows.append({"key": key, "kind": kind, "steps": ids, "lo": lo, "value": value, "hi": hi, "basis": basis_, "low": round(low), "mid": round(f(value)), "high": round(high),
                     "swing": round(high - low) if in_plan else max(0, round(high)), "breakeven": breakeven, "flips": flips, "in_plan": in_plan})

    for a in assumptions(cand):
        S = [by[i] for i in a["steps"]]
        planned = [s for s in S if s["id"] in at] or S

        def f(x, S=planned, kind=a["kind"]):
            return sum_in_order([net(s, at.get(s["id"], 0), horizon, settings, **{kind: x}) for s in S])
        zero, full = f(0), f(a["value"])
        even = round(a["value"] * zero / (zero - full) * 10) / 10 if zero < full else None   # net is a straight line in each number
        row(a["key"], a["kind"], a["steps"], a["lo"], a["value"], a["hi"], a["basis"], f, even)
    plan = [(by[i], k) for i, k in at.items()]
    for p in BUILT:
        S = [(s, k) for s, k in plan if s["score"]["pick"] == p]
        if S:
            row(f"share:{p}", "share", [s["id"] for s, _ in S], PICKS[p]["share_range"][0], PICKS[p]["share"], PICKS[p]["share_range"][1], "design",
                lambda x, S=S: sum_in_order([net(s, k, horizon, settings, share=x) for s, k in S]))
    if plan:
        ids = [s["id"] for s, _ in plan]
        row("rate", "rate", ids, settings["loaded_rate"] * RATE[0], settings["loaded_rate"], settings["loaded_rate"] * RATE[1], "assumed",
            lambda x: sum_in_order([net(s, k, horizon, settings, rate=x) for s, k in plan]))
        row("overrun", "overrun", ids, 0.0, 0.5, 1.0, "design",
            lambda u: sum_in_order([net(s, k, horizon, settings, overrun=_edge(u, PICKS[s["score"]["pick"]]["days_range"])) for s, k in plan]))
    rows.sort(key=lambda r: (-r["swing"], r["key"]))
    return rows


def _edge(u, r):
    return r[0] if u == 0 else r[1] if u == 1 else 1.0
