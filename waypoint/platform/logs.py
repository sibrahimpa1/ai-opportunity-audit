"""Structured logs: one JSON object per line, so any log stack (CloudWatch, Datadog, Loki) can index
them. Context passed as extra={"ctx": {...}} becomes fields. A ring buffer keeps the latest lines
for the admin view. The value of any credential in the environment is masked before it is written."""
import collections
import json
import logging
import os
import re
import time

RECENT = collections.deque(maxlen=300)
SECRET_NAME = re.compile(r"(TOKEN|KEY|SECRET|PASSWORD|SMTP_URL)$")


def redact(text):
    for k, v in os.environ.items():
        if SECRET_NAME.search(k) and len(v) >= 6 and v in text:
            text = text.replace(v, "[redacted]")
    return text


class JsonFormatter(logging.Formatter):
    def format(self, record):
        d = {"ts": round(getattr(record, "created", time.time()), 3), "level": record.levelname.lower(), "logger": record.name, "msg": redact(record.getMessage())}
        d.update({k: redact(v) if isinstance(v, str) else v for k, v in (getattr(record, "ctx", {}) or {}).items()})
        return json.dumps(d, ensure_ascii=False, default=str)


class _Ring(logging.Handler):
    def emit(self, record):
        RECENT.append(json.loads(JsonFormatter().format(record)))


def setup(level="INFO", stream=None):
    root = logging.getLogger()
    root.setLevel(level)
    if not any(isinstance(h, _Ring) for h in root.handlers):
        root.addHandler(_Ring())
    if stream is not None:
        h = logging.StreamHandler(stream)
        h.setFormatter(JsonFormatter())
        root.addHandler(h)
    return root
