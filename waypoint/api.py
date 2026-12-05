"""The delivery service API (FastAPI). X-User stands in for your SSO.

    pip install -r requirements-service.txt
    WAYPOINT_SERVICE=1 WAYPOINT_DB=var/service.db uvicorn waypoint.api:app --port 8000

    GET  /api/benefits, /api/deviations, /api/flags, /api/replans, /api/reports
    POST /api/steps/{id}/ship {external_id}     builder: a Make scenario or agent is live; a job checks it
    POST /api/measure                           consultant or admin: run this week's measurements now
    POST /api/replans/{id}/send                 consultant
    POST /api/replans/{id}/approve              client; only a re-plan the consultant sent
    GET  /api/jobs, /api/errors, /api/audit, /api/logs, /api/health
    POST /api/errors/{job}/retry|drop, PUT /api/settings/{key}, POST /api/worker/run
"""
from __future__ import annotations

import os

try:
    from fastapi import Body, FastAPI, Header, HTTPException
except ImportError:  # pragma: no cover
    FastAPI = None

from .platform.auth import Forbidden
from .service import Service


def make_app(svc):
    from .platform.logs import RECENT

    app = FastAPI(title="Waypoint", version="2.0")

    def guard(fn, *a):
        try:
            return fn(*a)
        except Forbidden as e:
            raise HTTPException(403, str(e))
        except (KeyError, TypeError):
            raise HTTPException(404, "Not found.")
        except ValueError as e:
            raise HTTPException(409, str(e))

    def read(who):
        guard(svc.roles.require, who, "read")

    def listing(fn):
        def view(x_user: str = Header(...)):
            read(x_user)
            return fn()
        return view

    for name, fn in (("benefits", svc.benefits), ("deviations", lambda: svc.s.list("deviations")), ("flags", lambda: svc.s.list("flags")),
                     ("replans", lambda: svc.s.list("replans")), ("reports", lambda: svc.reports)):
        app.get(f"/api/{name}", name=name)(listing(fn))

    @app.post("/api/steps/{sid}/ship", status_code=202)
    def ship(sid: str, body: dict = Body(...), x_user: str = Header(...)):
        return guard(svc.ship, x_user, sid, body.get("external_id"))

    @app.post("/api/measure", status_code=202)
    def measure(x_user: str = Header(...)):
        guard(svc.roles.require, x_user, "measure.run")
        svc.weekly()
        return svc.jobs.counts()

    @app.post("/api/replans/{pid}/send")
    def send(pid: str, x_user: str = Header(...)):
        return guard(svc.send_replan, x_user, pid)

    @app.post("/api/replans/{pid}/approve")
    def approve(pid: str, x_user: str = Header(...)):
        return guard(svc.approve_replan, x_user, pid)

    @app.post("/api/worker/run")
    def worker(x_user: str = Header(...)):
        read(x_user)
        return svc.jobs.run_due()

    @app.get("/api/jobs")
    def jobs(x_user: str = Header(...)):
        read(x_user)
        return svc.jobs.list(limit=200)

    @app.get("/api/errors")
    def errors(x_user: str = Header(...)):
        read(x_user)
        return svc.jobs.list("dead")

    @app.post("/api/errors/{job_id}/{what}")
    def error_action(job_id: int, what: str, x_user: str = Header(...)):
        if what not in ("retry", "drop"):
            raise HTTPException(404, "Use retry or drop.")
        guard(svc.error_action, x_user, job_id, what)
        return svc.jobs.get(job_id)

    @app.put("/api/settings/{k}")
    def setting(k: str, body: dict = Body(...), x_user: str = Header(...)):
        guard(svc.update_setting, x_user, k, body.get("value"))
        return {"key": k, "value": svc.s.setting(k)}

    @app.get("/api/audit")
    def audit(x_user: str = Header(...)):
        read(x_user)
        return {"entries": svc.audit.entries(limit=200), "verify": svc.audit.verify()}

    @app.get("/api/logs")
    def logs(x_user: str = Header(...)):
        read(x_user)
        return list(RECENT)

    @app.get("/api/health")
    def health():
        return {"ok": True, "jobs": svc.jobs.counts(), "audit": svc.audit.verify(), "integrations": svc.integrations()}

    return app


def _service():
    from .platform.logs import setup
    from .platform.store import Store
    setup()
    os.makedirs("var", exist_ok=True)
    return make_app(Service(store=Store(os.environ.get("WAYPOINT_DB", "var/service.db"))))


app = _service() if FastAPI and os.environ.get("WAYPOINT_SERVICE") == "1" else None
