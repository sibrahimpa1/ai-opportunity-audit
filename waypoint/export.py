"""The opportunities as CSV, safe to open in a spreadsheet: a cell that would run as a formula is kept as text."""
import csv
import io

from .data import PICKS

COLUMNS = ["Step", "Name", "Team", "Recommendation", "Risk", "Hours a month", "Hours saved", "Value a year", "Build days", "Build cost", "Running cost a year", "Payback months", "Sprint", "Reason"]


def cell(v):
    if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + v
    return "" if v is None else v


def opportunities(steps, sprints):
    at = {sid: k + 1 for k, sp in enumerate(sprints) for sid in sp}
    blocked = {s["id"] for s in steps if any(p["level"] == "block" for p in s["problems"])}
    out = io.StringIO()
    out.write("\ufeff")   # without it a spreadsheet reads accents as two wrong letters
    w = csv.writer(out, lineterminator="\r\n")
    w.writerow(COLUMNS)
    for s in steps:
        if s.get("excluded"):
            continue
        sc = s["score"]
        w.writerow([cell(v) for v in (s["id"], s["name"], s["lane"], PICKS[sc["pick"]]["label"], sc["risk"], sc["hours"], sc["saved"], sc["value"], sc["days"], sc["build"], sc["run"],
                                      sc["payback"], at.get(s["id"], "Blocked" if s["id"] in blocked else "Leave" if sc["pick"] == "leave" else "Not planned"), sc["why"])])
    return out.getvalue()


