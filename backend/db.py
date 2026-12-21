import asyncio
import json
import os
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


def configured():
    if env("DB_SOCKET"):
        return True
    if env("VERCEL") == "1":
        return all(
            env(name) for name in ("DB_HOST", "DB_USER", "DB_PASSWORD", "DB_NAME")
        )
    return bool(env("DB_PASSWORD"))


class DatabaseUnavailable(RuntimeError):
    pass


def database_port():
    value = env("DB_PORT", "3306")
    if (
        value.isascii()
        and value.isdecimal()
        and len(value) <= 5
        and 0 < int(value) <= 65535
    ):
        return int(value)
    return None


port = database_port()
engine = create_engine(
    URL.create(
        "mysql+pymysql",
        username=env("DB_USER", "iris_user"),
        password=env("DB_PASSWORD"),
        host=env("DB_HOST", "localhost"),
        port=port,
        database=env("DB_NAME", "Iris"),
    ),
    connect_args={
        "charset": "utf8mb4",
        "unix_socket": env("DB_SOCKET"),
        "connect_timeout": 5,
    },
    pool_pre_ping=True,
    isolation_level="READ COMMITTED",
    pool_size=10,
    max_overflow=0,
)


@event.listens_for(engine, "do_connect")
def require_database_configuration(dialect, connection_record, args, kwargs):
    if not configured() or port is None:
        raise DatabaseUnavailable("Missing or invalid database configuration")


def migrate():
    with engine.begin() as conn:
        for sql in Path(__file__).with_name("schema.sql").read_text().split(";"):
            if sql.strip():
                try:
                    conn.exec_driver_sql(sql)
                except DBAPIError as exc:
                    if exc.orig.args[0] not in (1060, 1061):
                        raise


class Database:
    def __init__(self, conn):
        self.conn = conn

    def run(self, sql, *params):
        return self.conn.exec_driver_sql(sql, params)

    def all(self, sql, *params):
        return [dict(row) for row in self.run(sql, *params).mappings()]

    def one(self, sql, *params):
        row = self.run(sql, *params).mappings().first()
        return dict(row) if row else None


# Queue requests before dispatching blocking work. Leave one connection for expiry.
_slots = asyncio.Semaphore(9)


async def slot():
    async with _slots:
        yield


def transaction(_slot: Annotated[None, Depends(slot, scope="function")]):
    with engine.begin() as conn:
        yield Database(conn)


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
