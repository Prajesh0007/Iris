import asyncio
import ipaddress
import json
import os
import ssl
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from dotenv import load_dotenv
from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import URL, create_engine, event
from sqlalchemy.exc import DBAPIError

load_dotenv()
env = os.getenv


TIDB_VARIABLES = {
    "DB_HOST": "TIDB_HOST",
    "DB_PORT": "TIDB_PORT",
    "DB_USER": "TIDB_USER",
    "DB_PASSWORD": "TIDB_PASSWORD",
    "DB_NAME": "TIDB_DATABASE",
}


def use_tidb():
    # A deliberately supplied DB_* connection takes precedence over the
    # Vercel marketplace integration; never combine credentials from both.
    return bool(env("TIDB_HOST")) and not (env("DB_HOST") or env("DB_SOCKET"))


def db_setting(name, default=None):
    return env(TIDB_VARIABLES[name], default) if use_tidb() else env(name, default)


def configured():
    if env("DB_SOCKET"):
        return True
    if use_tidb() or env("VERCEL") == "1":
        return all(
            db_setting(name) for name in ("DB_HOST", "DB_USER", "DB_PASSWORD", "DB_NAME")
        )
    return bool(db_setting("DB_PASSWORD"))


class DatabaseUnavailable(RuntimeError):
    pass


def tls_options():
    """Verify certificates and host names for remote production connections."""
    if env("DB_SOCKET"):
        return {}
    host = db_setting("DB_HOST", "localhost")
    try:
        local = ipaddress.ip_address(host).is_loopback
    except ValueError:
        local = host.lower() == "localhost"
    production = env("NODE_ENV") == "production" or env("VERCEL") == "1"
    required = use_tidb() or env("DB_TLS") == "true" or (production and not local)
    if not required:
        return {}
    try:
        context = ssl.create_default_context(cafile=env("DB_TLS_CA_FILE") or None)
    except (OSError, ValueError) as exc:
        raise DatabaseUnavailable("Database TLS configuration is invalid") from exc
    return {"ssl": context}


def database_port():
    value = db_setting("DB_PORT", "4000" if use_tidb() else "3306")
    if (
        value.isascii()
        and value.isdecimal()
        and len(value) <= 5
        and 0 < int(value) <= 65535
    ):
        return int(value)
    return None


port = database_port()
POOL_SIZE = 5 if use_tidb() or env("VERCEL") == "1" else 10
engine = create_engine(
    URL.create(
        "mysql+pymysql",
        username=db_setting("DB_USER", "iris_user"),
        password=db_setting("DB_PASSWORD"),
        host=db_setting("DB_HOST", "localhost"),
        port=port,
        database=db_setting("DB_NAME", "Iris"),
    ),
    connect_args={
        "charset": "utf8mb4",
        "unix_socket": env("DB_SOCKET"),
        "connect_timeout": 5,
        "read_timeout": 30,
        "write_timeout": 30,
        # CURRENT_TIMESTAMP and NOW() are UTC everywhere, whatever the server default.
        "init_command": "SET time_zone='+00:00'",
    },
    pool_pre_ping=True,
    pool_recycle=180,
    isolation_level="READ COMMITTED",
    pool_size=POOL_SIZE,
    max_overflow=0,
)


@event.listens_for(engine, "do_connect")
def require_database_configuration(dialect, connection_record, args, kwargs):
    if not configured() or port is None:
        raise DatabaseUnavailable("Missing or invalid database configuration")
    kwargs.update(tls_options())


def migrate():
    from administration import migrate as migrate_administration
    from features import migrate as migrate_features
    from normalization import normalize

    with engine.connect() as conn:
        lock = conn.exec_driver_sql("SELECT GET_LOCK(CONCAT('iris-schema-',DATABASE()),30)").scalar()
        if lock != 1:
            raise RuntimeError("Could not acquire schema migration lock")
        try:
            for sql in Path(__file__).with_name("schema.sql").read_text(encoding="utf-8-sig").split(";"):
                if sql.strip():
                    try:
                        conn.exec_driver_sql(sql)
                    except DBAPIError as exc:
                        if exc.orig.args[0] not in (1060, 1061):
                            raise
            normalize(conn)
            migrate_administration(conn)
            migrate_features(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.exec_driver_sql("SELECT RELEASE_LOCK(CONCAT('iris-schema-',DATABASE()))")

class Database:
    def __init__(self, conn):
        self.conn = conn
        # People to alert on their phones once this transaction is saved.
        self.notified = set()

    def run(self, sql, *params):
        return self.conn.exec_driver_sql(sql, params)

    def all(self, sql, *params):
        return [dict(row) for row in self.run(sql, *params).mappings()]

    def one(self, sql, *params):
        row = self.run(sql, *params).mappings().first()
        return dict(row) if row else None


# Queue requests before dispatching blocking work. Leave one connection for expiry.
_slots = asyncio.Semaphore(POOL_SIZE - 1)


async def slot():
    async with _slots:
        yield


def transaction(_slot: Annotated[None, Depends(slot, scope="function")]):
    with engine.begin() as conn:
        db = Database(conn)
        yield db
    if db.notified:
        # Imported here because push depends on this module.
        import push

        push.deliver(db.notified)


DB = Annotated[Database, Depends(transaction, scope="function")]


def uid():
    return str(uuid4())


def parse(value):
    return json.loads(value) if isinstance(value, str) else value


def iso(ms=None):
    dt = datetime.now(UTC) if ms is None else datetime.fromtimestamp(ms / 1000, UTC)
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def check(value, status=400, message="Invalid request"):
    if not value:
        raise HTTPException(status, message)


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=8000)]
