"""The engagement: who changed what, and when the report may go to the client.
The consultant can fix sources, adjust numbers (as stated assumptions), override a pick
with a reason, or leave a step out. The client confirms numbers. The report is published
only when nothing is blocked and every estimate is confirmed or stated as an assumption."""
import json
import os
from pathlib import Path

from . import audit
from .data import PEOPLE, PICKS, SETTINGS, SOURCES

MODEL = "claude-opus-5-5"


class EngagementError(Exception):
    pass


def extract():  # pragma: no cover - needs an API key
    """Live mode: Claude maps the workflows from the sources, in the same JSON as recorded.json."""
    import anthropic
    text = "\n\n".join(f"[{sid}] {src['title']}\n" + "\n".join(src["lines"]) for sid, src in SOURCES.items())
    schema = json.loads((Path(__file__).parent / "schema.json").read_text())
    msg = anthropic.Anthropic().beta.messages.create(
        model=MODEL, max_tokens=8000, betas=["server-side-fallback-2026-07-01"], fallbacks="default",
        output_config={"effort": "high", "format": {"type": "json_schema", "schema": schema}},
        system="Map the client's workflows into steps. For every step quote the exact source line that describes it, and quote the lines "
               "that give its monthly volume and minutes. If nobody gave a number, set the quote to null. Never invent numbers.",
        messages=[{"role": "user", "content": text}])
    return json.loads("".join(b.text for b in msg.content if b.type == "text"))


class Engagement:
    def __init__(self, settings=None):
        self.recorded = extract() if os.environ.get("WAYPOINT_LIVE") == "1" else audit.RECORDED
        self.settings = json.loads(json.dumps(settings or SETTINGS))
        self.edits, self.log = {}, []
        self.published = None

    def audit(self):
        return audit.build(self.recorded, self.settings, self.edits)

    def _step(self, sid):
        a = self.audit()
        try:
            return next(s for s in a["steps"] if s["id"] == sid)
        except StopIteration:
            raise EngagementError(f"No step {sid}")

    def _done(self, who, what):
        if self.published:
            self.published = None
            what += " (the published report was withdrawn)"
        self.log.append({"who": who, "what": what})

    def set_number(self, sid, kind, value, who):
        if kind not in ("volume", "minutes"):
            raise EngagementError("Only volume and minutes can be set.")
        if not isinstance(value, (int, float)) or value <= 0 or value > 100000:
            raise EngagementError("Enter a positive number.")
        self._step(sid)
        self.edits.setdefault(sid, {})[kind] = {"value": value, "by": who}
        self._done(who, f"set {kind} of {sid} to {value}" + (" (confirmed by the client)" if PEOPLE[who]["role"] == "client" else ""))

    def confirm(self, sid, who):
        """The client confirms both numbers as they stand."""
        if PEOPLE[who]["role"] != "client":
            raise EngagementError("Only the client can confirm their own numbers.")
        s = self._step(sid)
        for k in ("volume", "minutes"):
            self.edits.setdefault(sid, {})[k] = {"value": s[k], "by": who}
        self._done(who, f"confirmed the numbers for {sid}")

    def use_source(self, sid, source, line, who):
        if PEOPLE[who]["role"] != "consultant":
            raise EngagementError("Only the consultant links sources.")
        if source not in SOURCES or not 0 <= line < len(SOURCES[source]["lines"]):
            raise EngagementError("That line doesn't exist.")
        self.edits.setdefault(sid, {})["evidence"] = {"source": source, "line": line}
        self._done(who, f"linked {sid} to {source} line {line + 1}")

    def override(self, sid, pick, why, who):
        if PEOPLE[who]["role"] != "consultant":
            raise EngagementError("Only the consultant can change a recommendation.")
        if pick not in PICKS:
            raise EngagementError(f"Unknown recommendation {pick}.")
        if len((why or "").split()) < 4:
            raise EngagementError("Say why in a sentence; it goes into the report.")
        self.edits.setdefault(sid, {})["override"] = {"pick": pick, "why": why}
        self._done(who, f"changed {sid} to {PICKS[pick]['label']}")

    def exclude(self, sid, who, on=True):
        self.edits.setdefault(sid, {})["exclude"] = on
        self._done(who, f"{'left out' if on else 'brought back'} {sid}")

    def set_setting(self, key, value, who):
        if PEOPLE[who]["role"] != "consultant":
            raise EngagementError("Only the consultant changes the rubric.")
        if key not in ("loaded_rate", "day_rate", "sprint_days", "min_hours"):
            raise EngagementError(f"Unknown setting {key}.")
        self.settings[key] = value
        self._done(who, f"set {key.replace('_', ' ')} to {value}")

    def publish(self, who):
        if PEOPLE[who]["role"] != "consultant":
            raise EngagementError("The consultant publishes the report.")
        b = audit.blockers(self.audit())
        if b:
            raise EngagementError(f"{len(b)} thing(s) to settle first, e.g. {b[0]['step']}: {b[0]['text']}")
        self.published = {"by": who, "version": len(self.log) + 1}
        self.log.append({"who": who, "what": "published the report"})
        return self.published
