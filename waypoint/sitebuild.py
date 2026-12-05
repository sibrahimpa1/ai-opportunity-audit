"""Builds site/index.html. The checked steps, scores and evals come from the same Python
code the tests run; web/scoring.js recomputes scores and the roadmap when someone edits,
and tests/test_parity.py keeps it identical to audit.py."""
import json
import re
from pathlib import Path

from . import audit, evals, service
from .data import CLIENT, PEOPLE, PICKS, SETTINGS, SOURCES, TOOLS

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"


def checked():
    raw = audit.RECORDED["steps"]
    return [audit.check(s, raw) for s in raw]


def payload():
    return {"client": CLIENT, "people": PEOPLE, "picks": PICKS, "settings": SETTINGS, "tools": TOOLS, "sources": SOURCES,
            "workflows": audit.RECORDED["workflows"], "summary": audit.RECORDED["summary"], "checked": checked(),
            "baseline": audit.build(), "evals": evals.run(), "service": service.svc_payload()}


def build(out=ROOT / "site" / "index.html"):
    html = (WEB / "index.html").read_text()
    data = json.dumps(payload(), separators=(",", ":"), ensure_ascii=False).replace("</", "<\\/")
    for key, val in (("/*CSS*/", (WEB / "style.css").read_text()), ("/*DATA*/", "window.WAYPOINT = " + data + ";"),
                     ("/*SCORING*/", (WEB / "scoring.js").read_text()), ("/*APP*/", (WEB / "app.js").read_text())):
        html = html.replace(key, val)
    assert not re.search(r"<script[^>]+src=|<link[^>]+href=\"http", html), "the demo page must be self-contained"
    Path(out).parent.mkdir(exist_ok=True)
    Path(out).write_text(html)
    return str(Path(out).relative_to(ROOT))
