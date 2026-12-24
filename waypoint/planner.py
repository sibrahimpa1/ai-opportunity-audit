"""Picks which steps to build in which 30-day sprint for a budget, a build capacity, a risk limit and a
limit on how much change one team takes at a time. An exact search (branch and bound), not a ranking: the
answer is the best plan under those limits, and what was left out says why. When two linked steps are both
built, the earlier one ships in an earlier sprint. web/engine.js gives the same answers."""
import math

from .data import PICKS
from .ranges import span

LEVEL = {"low": 0, "medium": 1, "high": 2}
HORIZONS = (12, 24, 36)
DEFAULT = {"budget": None, "sprint_days": 12, "max_risk": "high", "team_limit": 2, "stance": "expected", "horizon": 24, "from": 0, "pins": {}}
NODES = 400000


class BadScenario(ValueError):
    pass


def scenario(given, settings, steps=None):
    """A complete, checked scenario. Unknown keys and values out of range are refused, not ignored."""
    given = given or {}
    if not isinstance(given, dict) or set(given) - set(DEFAULT):
        raise BadScenario("Unknown scenario field.")
    s = {**DEFAULT, "sprint_days": settings["sprint_days"], **given}

    def num(v, lo, hi):
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and lo <= v <= hi
    if s["budget"] is not None and not num(s["budget"], 0, 10_000_000):
        raise BadScenario("Budget: a number from 0 to 10,000,000, or none.")
    if not num(s["sprint_days"], 1, 90):
        raise BadScenario("Build days: from 1 to 90 in a sprint.")
    if s["max_risk"] not in LEVEL:
        raise BadScenario("Risk: low, medium or high.")
    if s["team_limit"] is not None and (not num(s["team_limit"], 1, 9) or s["team_limit"] != int(s["team_limit"])):
        raise BadScenario("Changes for one team: from 1 to 9 in a sprint, or no limit.")
    if s["stance"] not in ("expected", "cautious"):
        raise BadScenario("Numbers: expected or cautious.")
    if s["horizon"] not in HORIZONS:
        raise BadScenario("Horizon: 12, 24 or 36 months.")
    if isinstance(s["from"], (bool, float)) or s["from"] not in (0, 1, 2):
        raise BadScenario("The first open sprint is 0, 1 or 2.")
    if not isinstance(s["pins"], dict) or any(isinstance(v, (bool, float, list, dict)) or v not in (0, 1, 2, "in", "out") for v in s["pins"].values()):
        raise BadScenario("A step is fixed to sprint 0, 1 or 2, in, or out.")
    if steps is not None and set(s["pins"]) - {c["id"] for c in candidates(steps)}:
        raise BadScenario("A fixed step isn't one that can be built.")
    return s


def candidates(steps):
    return [s for s in steps if s["score"]["pick"] != "leave" and not s.get("excluded") and not any(p["level"] == "block" for p in s["problems"])]


def economics(step, settings, stance):
    """(value a year, running cost a year, build days). Cautious sits halfway to the bad end of each range."""
    sc = step["score"]
    if stance == "expected":
        return sc["value"], sc["run"], sc["days"]
    P = PICKS[sc["pick"]]
    v, m = ((lo + mid) / 2 for lo, mid, _ in (span(step, "volume"), span(step, "minutes")))
    share = (P["share_range"][0] + P["share"]) / 2
    days = math.ceil(sc["days"] * (1 + P["days_range"][1])) / 2
    return round(v * m / 60 * share * 12 * settings["loaded_rate"]), P.get("run_year", 0) + round(P.get("run_per_item", 0) * v * 12), days


def solve(steps, settings, sc, nodes=NODES):
    """The best plan for a checked scenario. Money is counted in twelfths of a dollar, so it stays in whole numbers."""
    pool = candidates(steps)
    ids = {s["id"] for s in pool}
    items = []
    for s in pool:
        pin = sc["pins"].get(s["id"])
        if pin == "out" or (LEVEL[s["score"]["risk"]] > LEVEL[sc["max_risk"]] and pin is None):
            continue
        value, run, days = economics(s, settings, sc["stance"])
        cost = round(days * settings["day_rate"])
        worth = [(value - run) * (sc["horizon"] - k - 1) - cost * 12 for k in range(3)]
        at = [pin] if isinstance(pin, int) else [0, 1, 2][sc["from"]:]
        if pin is None and worth[at[0]] <= 0:
            continue
        items.append({"id": s["id"], "lane": s["lane"], "days": days, "cost": cost, "worth": worth, "value": value, "run": run,
                      "at": at, "must": pin is not None, "after": [d for d in s.get("after", []) if d in ids]})
    items.sort(key=lambda i: (not i["must"], -(i["worth"][i["at"][0]] / i["days"]), i["id"]))
    linked = {i["id"]: set(i["after"]) for i in items}
    cap, budget, limit, n = sc["sprint_days"], sc["budget"], sc["team_limit"], len(items)
    best = {"worth": None, "at": {}}
    count = [0]

    def bound(i, days, money):
        """Never less than the rest can add: whole steps at their best, the last one in part."""
        total = 0
        for it in items[i:]:
            w = it["worth"][it["at"][0]]
            if it["must"]:
                total += w
                continue
            f = 1.0
            if it["days"] > days:
                f = days / it["days"]
            if money is not None and it["cost"] * f > money:
                f = money / it["cost"]
            total += w * f
            days -= it["days"] * f
            if money is not None:
                money -= it["cost"] * f
            if f < 1:
                break
        return total

    def go(i, at, used, teams, money, worth):
        count[0] += 1
        if count[0] > nodes:
            return
        if i == n:
            if best["worth"] is None or worth > best["worth"]:
                best["worth"], best["at"] = worth, dict(at)
            return
        if best["worth"] is not None and worth + bound(i, cap * 3 - used[0] - used[1] - used[2], money) < best["worth"] + 0.999:
            return
        it = items[i]
        for k in it["at"]:
            if used[k] + it["days"] > cap or (money is not None and it["cost"] > money):
                continue
            team = (it["lane"], k)
            if limit is not None and teams.get(team, 0) >= limit:
                continue
            if any((d in linked[it["id"]] and at[d] >= k) or (it["id"] in linked[d] and at[d] <= k) for d in at):
                continue
            at[it["id"]] = k
            used[k] += it["days"]
            teams[team] = teams.get(team, 0) + 1
            go(i + 1, at, used, teams, None if money is None else money - it["cost"], worth + it["worth"][k])
            teams[team] -= 1
            used[k] -= it["days"]
            del at[it["id"]]
        if not it["must"]:
            go(i + 1, at, used, teams, money, worth)

    go(0, {}, [0, 0, 0], {}, budget, 0)
    if best["worth"] is None:
        return {"feasible": False, "sprints": [[], [], []], "used": [0, 0, 0], "cost": 0, "net": 0, "value": 0, "run": 0, "hours": 0, "exact": count[0] <= nodes}
    return _totals(steps, [i for i in items if i["id"] in best["at"]], best["at"], best["worth"], count[0] <= nodes)


def _totals(steps, chosen, at, worth, exact):
    saved = {s["id"]: s["score"]["saved"] for s in steps}
    return {"feasible": True, "sprints": [[i["id"] for i in chosen if at[i["id"]] == k] for k in range(3)],
            "used": [sum(i["days"] for i in chosen if at[i["id"]] == k) for k in range(3)], "cost": sum(i["cost"] for i in chosen), "net": round(worth / 12),
            "value": sum(i["value"] for i in chosen), "run": sum(i["run"] for i in chosen), "hours": round(sum(round(saved[i["id"]] * 10) for i in chosen)) / 10, "exact": exact}


def evaluate(steps, sprints, settings, sc):
    """What a given plan returns under a scenario's horizon and stance, to compare it with the best one."""
    by, chosen, at, worth = {s["id"]: s for s in steps}, [], {}, 0
    for k, sp in enumerate(sprints):
        for sid in sp:
            value, run, days = economics(by[sid], settings, sc["stance"])
            cost = round(days * settings["day_rate"])
            worth += (value - run) * (sc["horizon"] - k - 1) - cost * 12
            at[sid] = k
            chosen.append({"id": sid, "days": days, "cost": cost, "value": value, "run": run})
    return _totals(steps, chosen, at, worth, True)


def explain(steps, settings, sc, plan):
    """Why each buildable step is not in the plan."""
    planned = {i for sp in plan["sprints"] for i in sp}
    out = []
    for s in candidates(steps):
        sid, sc_ = s["id"], s["score"]
        if sid in planned:
            continue
        value, run, days = economics(s, settings, sc["stance"])
        cost = round(days * settings["day_rate"])
        alone = round(((value - run) * (sc["horizon"] - sc["from"] - 1) - cost * 12) / 12)
        row = {"step": sid, "alone": alone, "cost": cost, "loss": None, "displaces": []}
        if sc["pins"].get(sid) == "out":
            row["why"] = "out"
        elif LEVEL[sc_["risk"]] > LEVEL[sc["max_risk"]]:
            row["why"] = "risk"
        elif alone <= 0:
            row["why"] = "return"
            row["months"] = math.ceil(cost * 12 / (value - run)) + 1 if value > run else None
        else:
            forced = solve(steps, settings, dict(sc, pins=dict(sc["pins"], **{sid: "in"})))
            row["why"] = "room" if forced["feasible"] else "fit"
            if forced["feasible"]:
                row["loss"] = plan["net"] - forced["net"]
                row["displaces"] = sorted(planned - {i for sp in forced["sprints"] for i in sp})
        out.append(row)
    return sorted(out, key=lambda r: (-r["alone"], r["step"]))


def relax(steps, settings, sc, plan):
    """What one more of each limit would add, so the client can see which one holds the plan back."""
    moves = []
    if sc["budget"] is not None:
        moves.append(("budget", 5000, dict(sc, budget=sc["budget"] + 5000)))
    moves.append(("sprint_days", 2, dict(sc, sprint_days=sc["sprint_days"] + 2)))
    if sc["team_limit"] is not None:
        moves.append(("team_limit", 1, dict(sc, team_limit=sc["team_limit"] + 1)))
    if sc["max_risk"] != "high":
        up = "medium" if sc["max_risk"] == "low" else "high"
        moves.append(("max_risk", up, dict(sc, max_risk=up)))
    return [{"limit": k, "by": by, "adds": solve(steps, settings, s)["net"] - plan["net"]} for k, by, s in moves]


def frontier(steps, settings, sc, points=9):
    """The best plan at each budget, up to the cost of building everything that pays."""
    top = solve(steps, settings, dict(sc, budget=None))["cost"]
    out = []
    for i in range(points):
        b = round(top * i / (points - 1))
        p = solve(steps, settings, dict(sc, budget=b))
        out.append({"budget": b, "cost": p["cost"], "net": p["net"], "steps": sum(len(x) for x in p["sprints"])})
    return out


def plan(steps, settings, given=None):
    """Solve a scenario and explain it."""
    sc = scenario(given, settings, steps)
    p = solve(steps, settings, sc)
    return dict(p, scenario=sc, left_out=explain(steps, settings, sc, p) if p["feasible"] else [], relax=relax(steps, settings, sc, p) if p["feasible"] else [],
                frontier=frontier(steps, settings, sc) if p["feasible"] else [])
