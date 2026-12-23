"""Compiles Java on a Judge0 server. Every other language runs in the browser instead.

The run is started and collected in two short requests, because waiting for a
compiler in one would hold a database connection for its whole duration.
"""
import logging
from base64 import b64decode, b64encode
from typing import Literal
from urllib.parse import urlsplit

import requests
from fastapi import APIRouter
from pydantic import Field

from auth import User, auth_limit
from db import Model, check, env

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/compiler")
JAVA = 62  # Judge0's own number for OpenJDK 13.


def enabled():
    return bool(env("JUDGE0_URL"))


def call(method, path, **options):
    address = env("JUDGE0_URL").rstrip("/")
    key = env("JUDGE0_KEY") or ""
    host = urlsplit(address).hostname or ""
    headers = {} if not key else {"X-RapidAPI-Key": key, "X-RapidAPI-Host": host} if host.endswith(".rapidapi.com") else {"X-Auth-Token": key}
    try:
        reply = requests.request(method, address + path, headers=headers, timeout=8, **options)
        reply.raise_for_status()
        return reply.json()
    except (requests.RequestException, ValueError) as exc:
        logger.error("Compiler request failed (%s)", type(exc).__name__)
        check(False, 503, "The compiler is busy or unavailable. Try again in a moment.")


@router.get("")
def languages(user: User):
    return {"languages": ["python", "javascript", "c", "cpp", *(["java"] if enabled() else [])]}


class Program(Model):
    language: Literal["java"]
    code: str = Field(min_length=1, max_length=20000)
    input: str = Field(default="", max_length=4000)


@router.post("/run", status_code=201)
def start(data: Program, user: User):
    check(enabled(), 503, "Java needs a compiler service. Ask your administrator to set one up.")
    # Marking runs every test of every student, one after another.
    auth_limit("compile", user["id"], 60 if user["role"] == "student" else 600, 300)
    text = lambda value: b64encode(value.encode()).decode()  # noqa: E731
    reply = call("POST", "/submissions?base64_encoded=true&wait=false", json={
        "language_id": JAVA,
        "source_code": text(data.code),
        "stdin": text(data.input),
        "cpu_time_limit": 5,
        "wall_time_limit": 10,
    })
    return {"id": str(reply.get("token", ""))}


@router.get("/run/{key}")
def collect(key: str, user: User):
    check(enabled() and key.replace("-", "").isalnum() and len(key) <= 64, 404)
    reply = call("GET", f"/submissions/{key}?base64_encoded=true&fields=status,stdout,stderr,compile_output,message,time")
    status = reply.get("status") or {}
    if status.get("id", 1) <= 2:
        return {"done": False}
    text = lambda name: b64decode(reply.get(name) or "").decode("utf-8", "replace")[:100_000]  # noqa: E731
    problem = text("compile_output") or text("stderr") or text("message")
    if status["id"] == 3:
        problem = ""
    return {"done": True, "output": text("stdout"), "error": problem or ("" if status["id"] == 3 else status.get("description", "The program stopped.")),
            "seconds": float(reply.get("time") or 0)}
