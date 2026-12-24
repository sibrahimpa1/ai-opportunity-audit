"""SQLite store. Records are JSON documents in typed collections, so each product keeps its own
domain model and still gets versions, search by status and a single backup file. `tx()` makes several
writes one unit across threads and processes; schema changes are applied once, in order."""
import json
import os
import sqlite3
import threading
import time
from contextlib import contextmanager

SCHEMA = [
    """CREATE TABLE IF NOT EXISTS records (
        collection TEXT NOT NULL, id TEXT NOT NULL, status TEXT, data TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1, created_at REAL NOT NULL, updated_at REAL NOT NULL,
        PRIMARY KEY (collection, id))""",
    "CREATE INDEX IF NOT EXISTS records_status ON records (collection, status)",
    """CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL,
        idempotency_key TEXT UNIQUE, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 4, run_after REAL NOT NULL, last_error TEXT,
        result TEXT, created_at REAL NOT NULL, finished_at REAL)""",
    "CREATE INDEX IF NOT EXISTS jobs_due ON jobs (status, run_after)",
    """CREATE TABLE IF NOT EXISTS audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, at REAL NOT NULL, actor TEXT NOT NULL, role TEXT,
        action TEXT NOT NULL, target TEXT, detail TEXT, prev_hash TEXT NOT NULL, hash TEXT NOT NULL)""",
    "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at REAL NOT NULL)",
    "CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)",
]
# Added after the first release; a database made before them is upgraded in place.
MIGRATIONS = ["ALTER TABLE jobs ADD COLUMN lease_until REAL"]


class Conflict(Exception):
    """Someone else saved the record first."""


class Result:
    """Rows already read. A live cursor on a shared connection can lose its rows to another thread."""

    def __init__(self, cur):
        self.rows, self.lastrowid, self.rowcount = cur.fetchall(), cur.lastrowid, cur.rowcount

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return self.rows

    def __iter__(self):
        return iter(self.rows)


class Store:
    def __init__(self, path=":memory:", clock=time.time):
        self.path, self.clock = path, clock
        if path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.lock, self._depth = threading.RLock(), 0
        if path != ":memory:":
            self.db.execute("PRAGMA journal_mode=WAL")
            self.db.execute("PRAGMA synchronous=FULL")
        self.migrate()

    @contextmanager
    def tx(self):
        """All or nothing. Takes the database's write lock first, so what is read inside can't change
        before it is written, whichever thread or process else is running. Nested calls join the outer one."""
        with self.lock:
            if self._depth:
                yield
                return
            self.db.execute("BEGIN IMMEDIATE")
            self._depth = 1
            try:
                yield
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
            else:
                self.db.execute("COMMIT")
            finally:
                self._depth = 0

    def migrate(self):
        with self.tx():
            for sql in SCHEMA:
                self.db.execute(sql)
            row = self.db.execute("SELECT version FROM schema_version").fetchone()
            if row is None:
                self.db.execute("INSERT INTO schema_version VALUES (?)", (len(SCHEMA),))
            done = (row["version"] if row else len(SCHEMA)) - len(SCHEMA)
            for sql in MIGRATIONS[done:]:
                self.db.execute(sql)
            self.db.execute("UPDATE schema_version SET version=?", (len(SCHEMA) + len(MIGRATIONS),))

    def x(self, sql, args=()):
        with self.lock:
            return Result(self.db.execute(sql, args))

    def close(self):
        with self.lock:
            self.db.close()

    # records
    def put(self, collection, id, data, status=None, expect_version=None):
        now = self.clock()
        with self.tx():
            row = self.db.execute("SELECT version FROM records WHERE collection=? AND id=?", (collection, id)).fetchone()
            if row is None:
                if expect_version:
                    raise Conflict(f"{collection}/{id} no longer exists")
                self.db.execute("INSERT INTO records VALUES (?,?,?,?,1,?,?)", (collection, id, status, json.dumps(data), now, now))
                return 1
            if expect_version is not None and row["version"] != expect_version:
                raise Conflict(f"{collection}/{id} changed (version {row['version']}, you had {expect_version})")
            self.db.execute("UPDATE records SET data=?, status=?, version=version+1, updated_at=? WHERE collection=? AND id=?",
                            (json.dumps(data), status, now, collection, id))
            return row["version"] + 1

    def get(self, collection, id):
        row = self.x("SELECT * FROM records WHERE collection=? AND id=?", (collection, id)).fetchone()
        return None if row is None else dict(json.loads(row["data"]), _status=row["status"], _version=row["version"])

    def list(self, collection, status=None, limit=500):
        q, a = "SELECT * FROM records WHERE collection=?", [collection]
        if status:
            q, a = q + " AND status=?", a + [status]
        rows = self.x(q + " ORDER BY created_at, id LIMIT ?", a + [limit]).fetchall()
        return [dict(json.loads(r["data"]), _status=r["status"], _version=r["version"]) for r in rows]

    def counts(self, collection):
        return {r[0] or "none": r[1] for r in self.x("SELECT status, COUNT(*) FROM records WHERE collection=? GROUP BY status", (collection,))}

    # settings
    def setting(self, key, default=None):
        row = self.x("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return default if row is None else json.loads(row[0])

    def set_setting(self, key, value):
        self.x("INSERT INTO settings VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
               (key, json.dumps(value), self.clock()))
