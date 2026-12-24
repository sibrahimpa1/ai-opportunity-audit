"""Builds site/index.html. The checked steps, scores and evals come from the same Python
code the tests run; web/scoring.js recomputes scores and the roadmap when someone edits,
and tests/test_parity.py keeps it identical to audit.py."""
import base64
import hashlib
import json
import re
from pathlib import Path

from . import audit, blueprint, evals, flow, planner, ranges, service
from .data import API, ARRIVALS, CLIENT, PEOPLE, PICKS, SETTINGS, SOURCES, TOOLS

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"


def checked():
    raw = audit.RECORDED["steps"]
    return [audit.check(s, raw) for s in raw]


def engine():
    """The constants web/engine.js shares with ranges.py, planner.py and flow.py."""
    return {"spread": ranges.SPREAD, "rate": ranges.RATE, "draws": ranges.DRAWS, "seed": ranges.SEED, "scenario": planner.DEFAULT, "arrivals": ARRIVALS,
            "days": flow.DAYS, "months": flow.MONTHS, "runs": flow.RUNS, "cases": flow.CASES, "flow_seed": flow.SEED, "manual": flow.MANUAL}


def constants():
    """The constants web/blueprint.js shares with blueprint.py."""
    return {"model": blueprint.MODEL, "months": blueprint.MONTHS, "channels": blueprint.CHANNELS, "events": blueprint.EVENTS, "cron": blueprint.CRON, "api": API}


def payload():
    return {"client": CLIENT, "people": PEOPLE, "picks": PICKS, "settings": SETTINGS, "tools": TOOLS, "blueprint": constants(), "sources": SOURCES,
            "workflows": audit.RECORDED["workflows"], "summary": audit.RECORDED["summary"], "checked": checked(), "engine": engine(),
            "baseline": audit.build(), "evals": evals.run(), "service": service.svc_payload()}


def script_json(obj):
    """JSON that can't close its script element or open a comment, whatever the data says."""
    data = json.dumps(obj, separators=(",", ":"), ensure_ascii=False)
    return data.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def build(out=ROOT / "site" / "index.html"):
    font = base64.b64encode((WEB / "vendor" / "manrope.woff2").read_bytes()).decode()
    parts = {"CSS": (WEB / "style.css").read_text().replace("FONT", "data:font/woff2;base64," + font), "DATA": "window.WAYPOINT = " + script_json(payload()) + ";",
             "SCORING": (WEB / "scoring.js").read_text() + (WEB / "engine.js").read_text() + (WEB / "blueprint.js").read_text(), "APP": (WEB / "icons.js").read_text() + (WEB / "app.js").read_text()}
    # the page may run only the scripts it was built with, load nothing and send nothing
    hashes = " ".join("'sha256-" + base64.b64encode(hashlib.sha256(parts[k].encode()).digest()).decode() + "'" for k in ("DATA", "SCORING", "APP"))
    parts["CSP"] = f"default-src 'none'; script-src {hashes}; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"
    html = re.sub(r"/\*(CSS|DATA|SCORING|APP|CSP)\*/", lambda m: parts[m.group(1)], (WEB / "index.html").read_text())
    assert not re.search(r"<script[^>]+src=|<link[^>]+href=\"http", html), "the demo page must be self-contained"
    Path(out).parent.mkdir(exist_ok=True)
    Path(out).write_text(html)
    return str(Path(out).relative_to(ROOT)) if Path(out).is_relative_to(ROOT) else str(out)
