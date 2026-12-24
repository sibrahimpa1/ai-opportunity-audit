"""Turns the model's map of the client's workflows into an audit a consultant can defend.
The model reads the sources and proposes steps; code checks every claim against them,
scores each step with a fixed rubric, picks build or buy by rule, and plans the roadmap."""
import json
import re
from difflib import SequenceMatcher
from pathlib import Path

from .data import PEOPLE, PICKS, SETTINGS, SOURCES, TOOLS

RECORDED = json.loads((Path(__file__).parent / "recorded.json").read_text())
JUDGEMENT = re.compile(r"\b(judgement|judgment|depends on|case by case|has to stay with|stay with me)\b", re.I)
MONEY = re.compile(r"\b(bank|payments?|refund\w*|payroll|discounts?|invoices?)\b", re.I)
SENSITIVE = re.compile(r"\b(sensitive|bank details|personal|medical)\b", re.I)
URGENT = re.compile(r"\b(urgent|before 6am|out of hours|immediately)\b", re.I)
DECISION = {"rule": 1.0, "extract": 0.7, "judgement": 0.0}
INPUTS = {"structured": 1.0, "semi": 0.6, "unstructured": 0.4}
WORD = re.compile(r"[^\W_]+(?:\.\d+)?%?")
HEDGE = re.compile(r"\b(about|around|roughly|maybe|approximately|or so)\b", re.I)
NUM = re.compile(r"(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?![\d%])(?:\s*-?\s*(min|hour|hr|day|second|week)?)", re.I)
THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
RISK_FLAGS = {"money": "moves or decides money", "sensitive": "touches sensitive data", "customer_facing": "goes to customers", "urgent": "is time-critical"}


STEP_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,19}")


def validate_map(recorded):
    """What makes a workflow map unusable, before any of it is scored or shown: the model's output is
    input like any other. An empty list means it is safe to build on."""
    bad = []
    flows = {w.get("id"): set(w.get("lanes", [])) for w in recorded.get("workflows", [])}
    steps = recorded.get("steps", [])
    ids = [s.get("id") for s in steps]
    for i in list(flows) + ids:
        if not isinstance(i, str) or not STEP_ID.fullmatch(i):
            bad.append(f"bad id {i!r}")
    if len(set(ids)) != len(ids):
        bad.append("two steps share an id")
    for s in steps:
        sid = s.get("id")
        if s.get("lane") not in flows.get(s.get("workflow"), set()):
            bad.append(f"{sid}: unknown workflow or lane")
        if s.get("decision") not in DECISION or s.get("inputs") not in INPUTS:
            bad.append(f"{sid}: unknown decision or input type")
        if not s.get("systems") or any(t not in TOOLS for t in s["systems"]):
            bad.append(f"{sid}: names a system that isn't on the tool list")
        for k in ("volume", "minutes"):
            v = s.get(k)
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 < v <= 100000:   # also refuses NaN
                bad.append(f"{sid}: {k} is not a positive number")
        if not isinstance(s.get("name"), str) or not s["name"].strip():
            bad.append(f"{sid}: has no name")
        if not isinstance(s.get("flags", []), list):
            bad.append(f"{sid}: flags are not a list")
        for k in ("evidence", "volume_quote", "minutes_quote"):
            if s.get(k) is not None and not (isinstance(s[k], dict) and isinstance(s[k].get("source"), str) and isinstance(s[k].get("quote"), str)):
                bad.append(f"{sid}: {k} is not a source and a quote")
        if not isinstance(s.get("after", []), list):
            bad.append(f"{sid}: after is not a list")
        elif any(d not in ids for d in s.get("after", [])):
            bad.append(f"{sid}: comes after a step that doesn't exist")
    after, settled = {s.get("id"): set(s.get("after") or []) & set(ids) for s in steps}, set()
    while True:
        ready = {i for i, d in after.items() if i not in settled and d <= settled}
        if not ready:
            break
        settled |= ready
    if len(settled) < len(after):
        bad.append("steps wait for each other in a circle: " + ", ".join(sorted(str(i) for i in set(after) - settled)))
    return bad


def norm(s):
    return " ".join(WORD.findall(THOUSANDS.sub("", s).lower().replace("’", "'").replace("'", "")))


def numbers(text, kind):
    """The numbers in a line that can be this kind: minutes are followed by "minutes", a volume is not a time."""
    out = []
    for whole, part, unit in NUM.findall(text):
        if (unit.lower() == "min") if kind == "minutes" else not unit:
            v = float(whole.replace(",", "") + part)
            out.append(int(v) if v == int(v) else v)
    return out


def find(ref):
    """(source, line index) where the quote really appears, else None. Four words at least."""
    if not ref or len(norm(ref.get("quote") or "").split()) < 4:
        return None
    src = SOURCES.get(ref.get("source"))
    if not src:
        return None
    q = norm(ref["quote"])
    for i, line in enumerate(src["lines"]):
        if f" {q} " in f" {norm(line)} ":   # whole words: "5 orders" is not in "85 orders"
            return {"source": ref["source"], "line": i}
    return None


def suggest_number(step, kind):
    """When the model's number has no source, look for a line that mentions the step and has a number."""
    words = {w for w in norm(step["name"]).split() if len(w) > 4}
    for sid, src in SOURCES.items():
        for i, line in enumerate(src["lines"]):
            low = norm(line)
            if (kind == "volume" and ("a month" in line or "per month" in line)) or (kind == "minutes" and "minute" in line):
                if words & set(low.split()) or any(w[:5] in low for w in words):
                    nums = numbers(line, kind)
                    if nums:
                        return {"value": nums[0], "source": sid, "line": i}
    return None


def suggest_evidence(step):
    """A real line that talks about the step, offered when the model's quote isn't in the sources."""
    keys = [w[:5] for w in norm(step["name"]).split() if len(w) >= 4]
    best = None
    for sid, src in SOURCES.items():
        for i, line in enumerate(src["lines"]):
            hits = sum(1 for k in keys if k in norm(line))
            if hits and (not best or hits > best[0]):
                best = (hits, {"source": sid, "line": i, "text": line})
    return best[1] if best else None


def check(step, all_steps):
    """Problems with a proposed step, and the corrected step."""
    s = dict(step, problems=[], flags=list(step.get("flags", [])), confirmed={"volume": False, "minutes": False}, hedged={"volume": False, "minutes": False})
    ev = find(step.get("evidence"))
    s["source"] = ev
    if not ev:
        s["problems"].append({"level": "block", "text": "The quoted evidence isn't in the sources. The model may have made it up."})
        s["evidence_suggest"] = suggest_evidence(step)
    texts = []
    if ev:
        texts.append(SOURCES[ev["source"]]["lines"][ev["line"]])
    for kind in ("volume", "minutes"):
        ref = step.get(kind + "_quote")
        hit = find(ref)
        if hit and step[kind] in numbers(ref["quote"], kind):
            s["confirmed"][kind] = True
            s["hedged"][kind] = bool(HEDGE.search(ref["quote"]))
            s[kind + "_source"] = hit
            texts.append(SOURCES[hit["source"]]["lines"][hit["line"]])
        else:
            sug = suggest_number(step, kind)
            if ref and not hit:
                s["problems"].append({"level": "block", "text": f"The {kind} quote isn't in the sources" + (f"; {sug['source']} says {sug['value']}." if sug else ".")})
            else:
                s["problems"].append({"level": "estimate", "text": f"{step[kind]} {'a month' if kind == 'volume' else 'minutes'} is an estimate; nobody said it. Confirm it with the client."})
            s[kind + "_suggest"] = sug
    # what the sources say about the step overrides what the model labelled
    # the cited lines, plus lines in the same sources that talk about this step's subject
    keys = [w[:5] for w in norm(step["name"]).split() if len(w) >= 4 and w not in ("from", "into", "them", "with", "build")]
    srcs = {r["source"] for r in (ev, s.get("volume_source"), s.get("minutes_source")) if r}
    related = [ln for sid in srcs for ln in SOURCES[sid]["lines"] if any(k in norm(ln) for k in keys)]
    near = " ".join(texts + related)
    if step["decision"] != "judgement" and JUDGEMENT.search(near):
        s["decision"] = "judgement"
        s["problems"].append({"level": "fixed", "text": "The sources call this a judgement call, so it's scored as one, not as a rule."})
    for flag, rx in (("money", MONEY), ("sensitive", SENSITIVE), ("urgent", URGENT)):
        if flag not in s["flags"] and rx.search(near):
            s["flags"].append(flag)
            s["problems"].append({"level": "fixed", "text": f"Marked as a step that {RISK_FLAGS[flag]}: the sources say so."})
    for other in all_steps:
        if other["id"] < step["id"] and other["workflow"] == step["workflow"] and set(other["systems"]) == set(step["systems"]) and \
                SequenceMatcher(None, norm(other["name"]), norm(step["name"])).ratio() > 0.45:
            s["duplicate_of"] = other["id"]
            s["problems"].append({"level": "block", "text": f"Same step as {other['id']} ({other['name']}). Counted once."})
    return s


def risk(step):
    f = set(step["flags"])
    if "money" in f and ("sensitive" in f or step["decision"] != "rule"):
        return "high"
    if f & {"money", "sensitive"} or len(f) >= 2:
        return "medium" if "money" not in f or step["decision"] == "rule" else "high"
    return "medium" if f else "low"


def fit(step, w):
    d, i = DECISION[step["decision"]], INPUTS[step["inputs"]]
    apis = [TOOLS[t]["api"] for t in step["systems"]]
    sy = 1.0 if all(apis) else 0.5 if any(apis) else 0.0
    v = step["volume"]
    vo = 1.0 if v >= 100 else 0.7 if v >= 50 else 0.4 if v >= 20 else 0.1
    got, of = w["decision"] * d + w["inputs"] * i + w["systems"] * sy + w["volume"] * vo, w["decision"] + w["inputs"] + w["systems"] + w["volume"]
    return round(got) if of == 100 else round(got * 100 / of) if of else 0


def pick(step, settings):
    hours = step["volume"] * step["minutes"] / 60
    r = risk(step)
    apis = [TOOLS[t]["api"] for t in step["systems"]]
    if hours < settings["min_hours"]:
        return "leave", f"Only {hours:.1f} hours a month: not worth building."
    if not all(apis) and step["decision"] == "rule" and hours < 20:
        missing = [t for t in step["systems"] if not TOOLS[t]["api"]]
        return "leave", f"{', '.join(missing)} {'has' if len(missing) == 1 else 'have'} no API; screen-scraping would be brittle for {hours:.0f} hours a month."
    if step["decision"] == "judgement" or r == "high":
        if step["decision"] == "judgement":
            return "assist", "A person must decide: it's a judgement call."
        return "assist", "A person must decide: it " + " and ".join(RISK_FLAGS[f] for f in sorted(step["flags"]) if f in RISK_FLAGS) + "."
    if step["inputs"] == "unstructured" or step["decision"] == "extract":
        return "agent", "Unstructured input: Claude reads it and a person reviews before anything is written."
    return "workflow", "Rule-based with structured data and APIs on both ends."


def score(step, settings=SETTINGS):
    """Everything the roadmap needs for one step, from the step and the settings alone."""
    p, why = step.get("override") or pick(step, settings)
    P = PICKS[p]
    hours = step["volume"] * step["minutes"] / 60
    saved = hours * P["share"]
    value = round(saved * 12 * settings["loaded_rate"])
    days = 0 if p == "leave" else P["base_days"] + max(0, len(step["systems"]) - 1)
    build = days * settings["day_rate"]
    run = P.get("run_year", 0) + round(P.get("run_per_item", 0) * step["volume"] * 12)
    net = value - run
    # rounded the same way in web/scoring.js: scale first, so both languages see the same number
    return {"pick": p, "why": why, "hours": round(hours * 10) / 10, "saved": round(saved * 10) / 10, "value": value, "days": days, "build": build, "run": run,
            "payback": round(build * 120 / net) / 10 if net > 0 and build else None, "fit": fit(step, settings["weights"]), "risk": risk(step),
            "priority": round(net * 100 / build) / 100 if build else 0}


def roadmap(steps, settings=SETTINGS, fixed=None, first=0):
    """Three 30-day sprints. Highest return first; a step waits for the steps it depends on;
    each sprint has a fixed number of build days. `fixed` steps have shipped and keep their sprint,
    whatever their score is now; nothing else goes into a sprint before `first`."""
    fixed = fixed or {}
    todo = [s for s in steps if s["id"] in fixed or s["score"]["pick"] != "leave" and not s.get("excluded") and not any(p["level"] == "block" for p in s["problems"])]
    eff = {s["id"]: s["score"]["priority"] for s in todo}
    for _ in range(len(todo)):   # a step that unlocks a high-return step inherits its priority
        for s in todo:
            for d in s.get("after", []):
                if d in eff and eff[d] < eff[s["id"]]:
                    eff[d] = eff[s["id"]]
    todo.sort(key=lambda s: (-eff[s["id"]], s.get("after") != [], s["id"]))
    placed, sprints = {}, [[] for _ in range(3)]
    used = [0, 0, 0]
    ids = {s["id"] for s in todo}
    for s in todo:
        if s["id"] in fixed:
            k = placed[s["id"]] = fixed[s["id"]]
            sprints[k].append(s["id"])
            used[k] += s["score"]["days"]
    for _ in range(len(todo)):
        for s in todo:
            if s["id"] in placed:
                continue
            deps = [d for d in s.get("after", []) if d in ids]
            if any(d not in placed for d in deps):
                continue
            start = max([placed[d] + (1 if steps_by(steps, d)["score"]["days"] else 0) for d in deps] + [first])
            start = min(start, 2)
            for k in range(start, 3):
                if used[k] + s["score"]["days"] <= settings["sprint_days"]:
                    placed[s["id"]] = k
                    used[k] += s["score"]["days"]
                    sprints[k].append(s["id"])
                    break
            else:
                placed[s["id"]] = 3
    later = [s["id"] for s in todo if placed.get(s["id"]) == 3 or s["id"] not in placed]
    return {"sprints": sprints, "used": used, "later": later}


MEASURED = {"name": "Measured in the client's systems", "role": "system"}  # numbers the delivery service measured


def steps_by(steps, sid):
    return next(s for s in steps if s["id"] == sid)


def build(recorded=RECORDED, settings=SETTINGS, edits=None):
    """The whole audit. `edits` are the consultant's and client's changes: {step_id: {...}}."""
    raw = recorded["steps"]
    steps = []
    for st in raw:
        s = check(st, raw)
        e = (edits or {}).get(st["id"], {})
        if e.get("evidence"):
            s["source"] = {"source": e["evidence"]["source"], "line": e["evidence"]["line"]}
            s["problems"] = [p for p in s["problems"] if not p["text"].startswith("The quoted evidence")]
        for k in ("volume", "minutes"):
            if k in e:
                s[k] = e[k]["value"]
                s["confirmed"][k] = e[k]["by"]
                unit = "a month" if k == "volume" else "minutes"
                s["problems"] = [p for p in s["problems"] if not (p["text"].startswith(f"The {k} quote") or p["text"].startswith(f"{st[k]} {unit}"))]
                who = PEOPLE.get(e[k]["by"], MEASURED)
                if who["role"] not in ("client", "system"):
                    s["problems"].append({"level": "assumption", "text": f"{s[k]} {unit}: {who['name']}'s estimate, shown as an assumption in the report."})
        if e.get("range"):
            s["range"] = e["range"]
        if e.get("override"):
            s["override"] = (e["override"]["pick"], e["override"]["why"])
        if s.get("duplicate_of") or e.get("exclude"):
            s["excluded"] = True
        s["score"] = score(s, settings)
        steps.append(s)
    return {"steps": steps, "roadmap": roadmap(steps, settings), "workflows": recorded["workflows"], "summary": recorded["summary"]}


def blockers(audit):
    """What stops the report from going to the client."""
    out = []
    for s in audit["steps"]:
        if s.get("excluded"):
            continue
        for p in s["problems"]:
            if p["level"] in ("block", "estimate"):
                out.append({"step": s["id"], "text": p["text"]})
    return out
