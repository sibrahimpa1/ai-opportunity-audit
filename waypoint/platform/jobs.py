"""Background jobs. Enqueue with an idempotency key and the same work is never queued twice.
A worker claims a due job with a lease, so two workers never run the same one and a job whose worker
died is picked up again when the lease runs out. A failure is retried with exponential backoff until
max_attempts, then parked as dead for a person to retry or drop. Errors that can't succeed on retry
raise Permanent and go straight to dead. A job can run more than once: handlers are idempotent."""
import json
import logging
import threading
import traceback

from .logs import redact

log = logging.getLogger("jobs")
MAX_BACKOFF = 6 * 3600


class Permanent(Exception):
    """Retrying won't help."""


class NotDead(Exception):
    """Only a job in the error queue can be retried or dropped."""


class Jobs:
    def __init__(self, store, audit=None, base_delay=30.0, lease=300.0):
        self.s, self.audit, self.base_delay, self.lease, self.handlers = store, audit, base_delay, lease, {}

    def handler(self, kind):
        def wrap(fn):
            self.handlers[kind] = fn
            return fn
        return wrap

    def enqueue(self, kind, payload, key=None, max_attempts=4, delay=0.0):
        now = self.s.clock()
        with self.s.tx():
            if key:
                row = self.s.x("SELECT id, status FROM jobs WHERE idempotency_key=?", (key,)).fetchone()
                if row:
                    return {"id": row["id"], "status": row["status"], "duplicate": True}
            cur = self.s.x("INSERT INTO jobs (kind, payload, idempotency_key, status, max_attempts, run_after, created_at) VALUES (?,?,?,?,?,?,?)",
                           (kind, json.dumps(payload), key, "queued", max_attempts, now + delay, now))
            return {"id": cur.lastrowid, "status": "queued", "duplicate": False}

    def get(self, job_id):
        r = self.s.x("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        return None if r is None else self._row(r)

    def _row(self, r):
        d = dict(r)
        d["payload"] = json.loads(d["payload"])
        d["result"] = json.loads(d["result"]) if d["result"] else None
        return d

    def list(self, status=None, limit=200):
        q, a = "SELECT * FROM jobs", []
        if status:
            q, a = q + " WHERE status=?", [status]
        return [self._row(r) for r in self.s.x(q + " ORDER BY id DESC LIMIT ?", a + [limit]).fetchall()]

    def counts(self):
        return {r[0]: r[1] for r in self.s.x("SELECT status, COUNT(*) FROM jobs GROUP BY status")}

    def _claim(self):
        now = self.s.clock()
        with self.s.tx():
            r = self.s.x("SELECT * FROM jobs WHERE (status IN ('queued','retry') AND run_after<=?) OR (status='running' AND lease_until<=?) "
                         "ORDER BY run_after, id LIMIT 1", (now, now)).fetchone()
            if not r:
                return None
            self.s.x("UPDATE jobs SET status='running', attempts=attempts+1, lease_until=? WHERE id=?", (now + self.lease, r["id"]))
        job = self._row(r)
        job["crashed"] = r["status"] == "running"
        job["attempts"] += 1
        return job

    def run_due(self, limit=100, stop=None):
        """Run every job that is due now. Returns what happened, for logs and tests."""
        done = []
        for _ in range(limit):
            if stop is not None and stop.is_set():
                break
            job = self._claim()
            if not job:
                break
            done.append(self._run(job))
        return done

    def _finish(self, job, sql, args):
        """Only the attempt that holds the lease may write the outcome."""
        return self.s.x(f"UPDATE jobs SET {sql} WHERE id=? AND status='running' AND attempts=?", args + (job["id"], job["attempts"])).rowcount == 1

    def _run(self, job):
        fn = self.handlers.get(job["kind"])
        ctx = {"job": job["id"], "kind": job["kind"], "attempt": job["attempts"]}
        try:
            if fn is None:
                raise Permanent(f"no handler for {job['kind']}")
            if job["crashed"] and job["attempts"] > job["max_attempts"]:
                raise Permanent("the worker stopped during every attempt")
            result = fn(job["payload"], job)
            if not self._finish(job, "status='done', result=?, last_error=NULL, finished_at=?, lease_until=NULL", (json.dumps(result), self.s.clock())):
                log.warning("job lease lost", extra={"ctx": ctx})
                return {"id": job["id"], "status": "lost"}
            log.info("job done", extra={"ctx": ctx})
            return {"id": job["id"], "status": "done"}
        except Exception as e:  # noqa: BLE001 - every failure is recorded on the job
            permanent = isinstance(e, Permanent) or job["attempts"] >= job["max_attempts"]
            status, text = "dead" if permanent else "retry", redact(str(e))[:500]
            delay = min(MAX_BACKOFF, self.base_delay * (2 ** (job["attempts"] - 1)))
            with self.s.tx():
                if not self._finish(job, "status=?, last_error=?, run_after=?, lease_until=NULL", (status, f"{type(e).__name__}: {text}", self.s.clock() + delay)):
                    return {"id": job["id"], "status": "lost"}
                if status == "dead" and self.audit:
                    self.audit.record("system", "job.dead", f"job:{job['id']}", {"kind": job["kind"], "error": text})
            log.warning("job failed", extra={"ctx": dict(ctx, status=status, error=text)})
            if not isinstance(e, (Permanent, ConnectionError, TimeoutError, RuntimeError, ValueError, KeyError)):
                log.debug(redact(traceback.format_exc()))
            return {"id": job["id"], "status": status, "error": text}

    def _settle(self, job_id, actor, sql, args, action):
        with self.s.tx():
            job = self.get(job_id)
            if job is None:
                raise KeyError(job_id)
            if job["status"] != "dead":
                raise NotDead(f"Job {job_id} is {job['status']}, not in the error queue.")
            self.s.x(f"UPDATE jobs SET {sql} WHERE id=?", args + (job_id,))
            if self.audit:
                self.audit.record(actor, action, f"job:{job_id}")

    def retry(self, job_id, actor="system"):
        self._settle(job_id, actor, "status='queued', run_after=?, attempts=0", (self.s.clock(),), "job.retry")

    def drop(self, job_id, actor="system"):
        self._settle(job_id, actor, "status='dropped', finished_at=?", (self.s.clock(),), "job.drop")


class Worker:
    """Runs due jobs and a scheduler tick until stopped. stop() lets the current job finish."""

    def __init__(self, jobs, tick=None, every=2.0):
        self.jobs, self.tick, self.every = jobs, tick, every
        self.stopping, self.thread, self.beat = threading.Event(), None, None

    def start(self):
        self.thread = threading.Thread(target=self._loop, name="waypoint-worker", daemon=True)
        self.thread.start()
        return self

    def _loop(self):
        while not self.stopping.is_set():
            try:
                if self.tick:
                    self.tick()
                self.jobs.run_due(stop=self.stopping)
                self.beat = self.jobs.s.clock()
            except Exception as e:  # noqa: BLE001 - one bad pass must not end the worker
                log.error("worker pass failed", extra={"ctx": {"error": redact(str(e))}})
            self.stopping.wait(self.every)

    def alive(self):
        return bool(self.thread and self.thread.is_alive())

    def stop(self, timeout=20.0):
        self.stopping.set()
        if self.thread:
            self.thread.join(timeout)
        return not self.alive()
