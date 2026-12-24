"""The delivery service API (FastAPI). Every call needs a signed token: Authorization: Bearer <token>.

    pip install -r requirements-service.txt
    export WAYPOINT_SECRET=$(python -c "import secrets; print(secrets.token_hex(32))")
    WAYPOINT_SERVICE=1 WAYPOINT_DB=var/service.db uvicorn waypoint.api:app --port 8000
    python -m waypoint token alex

    GET  /api/benefits, /api/deviations, /api/flags, /api/replans, /api/reports     any role
    POST /api/steps/{id}/ship {external_id}     builder: a Make scenario or agent is live; a job checks it
    POST /api/measure                           consultant or admin: run this week's measurements now
    GET  /api/opportunities.csv                 any role
    GET  /api/steps/{id}/blueprint              any role: the flow, the checks before it goes live, when to switch it off
    GET  /api/steps/{id}/workflow.json          any role: the same flow as a file n8n can import
    POST /api/scenarios {limits}                any role: the best plan for those limits, its range, what matters, where work queues
    POST /api/replans {limits}                  consultant: propose that plan for the remaining sprints
    POST /api/replans/{id}/send                 consultant
    POST /api/replans/{id}/approve              client; only a re-plan the consultant sent
    GET  /api/jobs, /api/errors, /api/audit, /api/integrations      everyone but the client
    GET  /api/logs, POST /api/errors/{job}/retry|drop, PUT /api/settings/{key}      admin
    GET  /healthz (the process is up), /readyz (the database can be written and the worker is running)
"""
from __future__ import annotations

import logging
import os
import uuid
from contextlib import asynccontextmanager

try:
    from fastapi import Body, Depends, FastAPI, Header, HTTPException
    from fastapi.responses import JSONResponse, Response
except ImportError:  # pragma: no cover
    FastAPI = None

from .platform.auth import MIN_SECRET, Forbidden, Unauthenticated, verify
from .platform.jobs import NotDead, Worker
from .platform.logs import RECENT, redact
from .platform.store import Conflict
from .planner import BadScenario
from .service import Service

log = logging.getLogger("api")
MAX_BODY = 64 * 1024
HEADERS = [(b"x-content-type-options", b"nosniff"), (b"x-frame-options", b"DENY"), (b"referrer-policy", b"no-referrer"),
           (b"cache-control", b"no-store"), (b"content-security-policy", b"default-src 'none'; frame-ancestors 'none'")]


class Edge:
    """Outermost layer: refuses bodies over the limit, counted as they arrive so a missing or false
    Content-Length doesn't help, and adds the security headers to every response."""

    def __init__(self, app, limit=MAX_BODY, headers=True):
        self.app, self.limit, self.headers = app, limit, headers

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def out(message):
            if message["type"] == "http.response.start" and self.headers:
                message = dict(message, headers=list(message.get("headers", [])) + HEADERS)
            await send(message)

        body, more = b"", True
        while more:
            m = await receive()
            if m["type"] == "http.disconnect":
                return
            body, more = body + m.get("body", b""), m.get("more_body", False)
            if len(body) > self.limit:
                return await JSONResponse({"detail": f"The request is over {self.limit // 1024} KB."}, 413)(scope, receive, out)
        sent = False

        async def replay():
            nonlocal sent
            if sent:
                return await receive()
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await self.app(scope, replay, out)


def make_app(svc, secret=None, dev=False, worker=None):
    """`dev=True` also accepts a plain X-User header and serves /docs. Never use it on a network."""

    @asynccontextmanager
    async def lifespan(_):
        if worker:
            worker.start()
        yield
        if worker and not worker.stop():
            log.warning("worker still busy at shutdown; its job is picked up again when the lease runs out")

    app = FastAPI(title="Waypoint", version="3.0", lifespan=lifespan, docs_url="/docs" if dev else None, redoc_url=None, openapi_url="/openapi.json" if dev else None)
    app.add_middleware(Edge, headers=not dev)

    for exc, code in ((Unauthenticated, 401), (Forbidden, 403), (Conflict, 409), (NotDead, 409), (BadScenario, 422), (ValueError, 409)):
        app.add_exception_handler(exc, lambda _, e, code=code: JSONResponse({"detail": str(e)}, code, {"WWW-Authenticate": "Bearer"} if code == 401 else None))
    app.add_exception_handler(KeyError, lambda _, e: JSONResponse({"detail": "Not found."}, 404))

    @app.exception_handler(Exception)
    async def crash(_, e):
        ref = uuid.uuid4().hex[:12]
        log.error("unhandled error", extra={"ctx": {"ref": ref, "error": redact(f"{type(e).__name__}: {e}")}})
        return JSONResponse({"detail": f"Something went wrong. Reference {ref}."}, 500)

    def caller(authorization: str = Header(None), x_user: str = Header(None)):
        if authorization and authorization.startswith("Bearer ") and secret:
            return verify(secret, authorization[7:], svc.s.clock())
        if dev and x_user:
            return x_user
        raise Unauthenticated("Sign in first.")

    def allowed(perm):
        def check(who: str = Depends(caller)):
            svc.roles.require(who, perm)
            return who
        return check

    def text(body, key):
        v = body.get(key)
        if not isinstance(v, str):
            raise HTTPException(422, f"{key} is missing or isn't text.")
        return v

    def listing(path, perm, fn):
        def view(who: str = Depends(allowed(perm))):
            return fn()
        app.get(f"/api/{path}", name=path)(view)

    listing("benefits", "read", svc.benefits)
    for name in ("deviations", "flags", "replans"):
        listing(name, "read", lambda name=name: svc.s.list(name))
    listing("reports", "read", lambda: svc.reports)
    listing("jobs", "ops.read", lambda: svc.jobs.list(limit=200))
    listing("errors", "ops.read", lambda: svc.jobs.list("dead"))
    listing("audit", "ops.read", lambda: {"entries": svc.audit.entries(limit=200), "verify": svc.audit.verify()})
    listing("integrations", "ops.read", svc.integrations)
    listing("logs", "logs.read", lambda: list(RECENT))

    @app.post("/api/steps/{sid}/ship", status_code=202)
    def ship(sid: str, body: dict = Body(...), who: str = Depends(caller)):
        return svc.ship(who, sid, text(body, "external_id"))

    @app.post("/api/measure", status_code=202)
    def measure(who: str = Depends(allowed("measure.run"))):
        svc.weekly()
        return svc.jobs.counts()

    @app.get("/api/opportunities.csv")
    def opportunities(who: str = Depends(allowed("read"))):
        return Response(svc.csv(), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": 'attachment; filename="opportunities.csv"'})

    @app.get("/api/steps/{sid}/blueprint")
    def blueprint(sid: str, who: str = Depends(allowed("read"))):
        return svc.blueprint(sid)

    @app.get("/api/steps/{sid}/workflow.json")
    def workflow(sid: str, who: str = Depends(allowed("read"))):
        w = svc.blueprint(sid)   # an id that isn't a step never gets as far as the file name
        return JSONResponse(w["workflow"], headers={"Content-Disposition": f'attachment; filename="waypoint-{w["step"]}.json"'})

    @app.post("/api/scenarios")
    def explore(body: dict = Body(...), who: str = Depends(caller)):
        return svc.explore(who, body)

    @app.post("/api/replans", status_code=201)
    def propose(body: dict = Body(...), who: str = Depends(caller)):
        return svc.propose_scenario(who, body)

    @app.post("/api/replans/{pid}/send")
    def send(pid: str, who: str = Depends(caller)):
        return svc.send_replan(who, pid)

    @app.post("/api/replans/{pid}/approve")
    def approve(pid: str, who: str = Depends(caller)):
        return svc.approve_replan(who, pid)

    @app.post("/api/worker/run")
    def run(who: str = Depends(allowed("worker.run"))):
        return svc.jobs.run_due()

    @app.post("/api/errors/{job_id}/{what}")
    def error_action(job_id: int, what: str, who: str = Depends(caller)):
        if job_id > 2 ** 63 - 1:   # larger than any id the database can hold
            raise HTTPException(404, "Not found.")
        if what not in ("retry", "drop"):
            raise HTTPException(404, "Use retry or drop.")
        svc.error_action(who, job_id, what)
        return svc.jobs.get(job_id)

    @app.put("/api/settings/{k}")
    def setting(k: str, body: dict = Body(...), who: str = Depends(caller)):
        svc.update_setting(who, k, body.get("value"))
        return {"key": k, "value": svc.s.setting(k)}

    @app.get("/healthz")
    @app.get("/api/health", include_in_schema=False)
    def healthz():
        return {"ok": True}

    @app.get("/readyz")
    def readyz():
        checks = {"database": True, "worker": worker.alive() if worker else True}
        try:
            with svc.s.tx():
                svc.s.x("UPDATE schema_version SET version=version")
        except Exception:  # noqa: BLE001 - any failure means not ready
            checks["database"] = False
        return JSONResponse({"ok": all(checks.values()), "checks": checks}, 200 if all(checks.values()) else 503)

    return app


def _service():
    import sys

    from .platform.logs import setup
    from .platform.store import Store
    dev, secret = os.environ.get("WAYPOINT_DEV") == "1", os.environ.get("WAYPOINT_SECRET", "")
    if not dev and len(secret) < MIN_SECRET:
        raise SystemExit(f"Set WAYPOINT_SECRET to at least {MIN_SECRET} random characters (or WAYPOINT_DEV=1 on your own machine).")
    setup(stream=sys.stderr)
    svc = Service(store=Store(os.environ.get("WAYPOINT_DB", "var/service.db")))
    return make_app(svc, secret=secret or None, dev=dev, worker=Worker(svc.jobs, svc.tick))


app = _service() if FastAPI and os.environ.get("WAYPOINT_SERVICE") == "1" else None
