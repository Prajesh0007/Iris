import asyncio
import logging
import os
import secrets
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError, IntegrityError

import activities
import administration
import assessments
import auth
import bank
import campus
import classroom
import compiler
import dashboard
import family
import features
import google_login
import gradebook
import interviews
import mail
import marking
import notebook
import notifications
import photos
import privacy
import push
import reminders
import twostep
from auth import Account
from db import DB, Database, DatabaseUnavailable, check, engine, migrate
from normalization import VERSION

logger = logging.getLogger(__name__)


def sweep(cleanup):
    if cleanup:
        with engine.begin() as conn:
            conn.exec_driver_sql("DELETE FROM sessions WHERE expires<NOW()")
    return assessments.expire()


def remind():
    with engine.begin() as conn:
        db = Database(conn)
        reminders.run(db)
    push.deliver(db.notified)


def catch_up():
    """A serverless instance has no worker, so it does the pending work once as it starts."""
    sweep(True)
    with engine.connect() as conn:
        current = features.ready(Database(conn))
    if not current:
        features.upgrade()
    remind()


async def maintenance():
    cycle = 0
    while True:
        await asyncio.sleep(15)
        cycle += 1
        try:
            await asyncio.to_thread(sweep, cycle % 240 == 0)
            await asyncio.to_thread(remind)
        except Exception as exc:  # noqa: BLE001 - keep expiry worker alive
            logger.error("Assessment cleanup failed: %s", type(exc).__name__)


@asynccontextmanager
async def lifespan(app):
    if os.getenv("VERCEL") == "1":
        # The base schema stays a separate release step. This only ever adds tables, and
        # Iris runs without them, so a failure must not stop the instance.
        try:
            await asyncio.to_thread(catch_up)
        except Exception as exc:  # noqa: BLE001 - keep serving
            logger.error("Startup work failed: %s", type(exc).__name__)
        yield
        engine.dispose()
        return
    migrate()
    sweep(True)
    task = asyncio.create_task(maintenance())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        engine.dispose()


app = FastAPI(
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    redirect_slashes=False,
)
for routes in (
    auth.router,
    twostep.router,
    google_login.router,
    notifications.router,
    notebook.router,
    # Before assessments and campus, whose addresses match any two or three parts.
    marking.router,
    activities.router,
    family.router,
    privacy.router,
    assessments.router,
    bank.router,
    # Before campus, whose delete route matches any two-part address.
    interviews.router,
    photos.router,
    push.router,
    dashboard.router,
    classroom.router,
    gradebook.router,
    campus.router,
    administration.router,
    compiler.router,
):
    app.include_router(routes, prefix="/api")


def error(status, message):
    return JSONResponse({"error": message}, status_code=status)


@app.exception_handler(HTTPException)
async def failed(request, exc):
    return error(exc.status_code, exc.detail)


@app.exception_handler(RequestValidationError)
async def invalid(request, exc):
    issue = exc.errors()[0]
    return error(400, " ".join(map(str, issue["loc"][1:])) + " " + issue["msg"])


@app.get("/")
def root():
    return {"service": "Iris API", "health": "/api/health"}


@app.get("/api/config")
def config():
    return {"maxUploadBytes": campus.upload_limit(), "email": mail.enabled()}


@app.get("/api/features")
def available_features(user: Account, db: DB):
    return {"campus": features.ready(db)}


@app.get("/api/internal/maintenance")
def scheduled_maintenance(request: Request):
    # Called once a day by the schedule in vercel.json. With CRON_SECRET set, Vercel sends it
    # as a bearer token and nobody else gets in. Without it the work still runs: it only does
    # what is already due and repeats nothing, so the limit is there to stop someone wasting time.
    secret = os.getenv("CRON_SECRET")
    if secret:
        supplied = request.headers.get("authorization", "")
        expected = f"Bearer {secret}"
        check(secrets.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8")), 401, "Unauthorized")
    else:
        auth.auth_limit("maintenance", "", 6, 3600)
    processed = sweep(True)
    remind()
    return {"processed": processed}


@app.get("/api/health")
def health():
    with engine.connect() as connection:
        connection.exec_driver_sql("SELECT id FROM users LIMIT 0")
        connection.exec_driver_sql("SELECT bucket FROM auth_limits LIMIT 0")
        connection.exec_driver_sql("SELECT email FROM class_members LIMIT 0")
        connection.exec_driver_sql("SELECT answer_revision FROM attempts LIMIT 0")
        version = connection.exec_driver_sql("SELECT version FROM schema_migrations WHERE version=%s", (VERSION,)).scalar()
        check(version, 503, "The Iris database migration is required.")
        connection.exec_driver_sql("SELECT class_id FROM exams_class_targets LIMIT 0")
        connection.exec_driver_sql("SELECT response FROM attempt_answers LIMIT 0")
        version = connection.exec_driver_sql("SELECT version FROM schema_migrations WHERE version=%s", (administration.VERSION,)).scalar()
        check(version, 503, "The Iris account administration migration is required.")
        connection.exec_driver_sql("SELECT suspended FROM users LIMIT 0")
        connection.exec_driver_sql("SELECT id FROM teacher_invitations LIMIT 0")
        connection.exec_driver_sql("SELECT id FROM account_audit LIMIT 0")
    return {"status": "ok"}


def database_response(exc):
    if isinstance(exc, DatabaseUnavailable):
        logger.error("Database configuration is missing or invalid")
    else:
        logger.error("Database unavailable (code %s)", exc.orig.args[0])
    return error(
        503, "Iris cannot reach its account database. Contact your Iris administrator."
    )


@app.exception_handler(DatabaseUnavailable)
async def missing_database(request, exc):
    return database_response(exc)


@app.exception_handler(DBAPIError)
async def database_error(request, exc):
    if exc.orig.args and exc.orig.args[0] in (
        1044,
        1045,
        1049,
        1054,
        1146,
        2002,
        2003,
        2005,
        2006,
        2013,
    ):
        return database_response(exc)
    logger.error("Database operation failed (%s)", type(exc).__name__)
    return error(500, "Unable to complete request.")


@app.exception_handler(IntegrityError)
async def conflict(request, exc):
    if exc.orig.args[0] == 1062:
        return error(409, "This record already exists.")
    return error(500, "Unable to complete request.")


@app.middleware("http")
async def protect(request: Request, call_next):
    try:
        path = request.url.path
        check(
            not auth.production
            or os.getenv("VERCEL") == "1"
            or request.url.scheme == "https",
            403,
            "HTTPS required.",
        )
        ip = auth.address(request)
        auth.limit(("api", ip), 6000, 60)
        if request.method != "GET":
            headers = request.headers
            check(
                headers.get("content-type", "").split(";")[0] == "application/json"
                and headers.get("x-iris") == "1"
                and headers.get("sec-fetch-site", "same-origin") == "same-origin",
                403,
                "Use the Iris app.",
            )
            maximum = (
                16384
                if path.startswith("/api/auth/google/")
                else 4096
                if path.startswith("/api/auth/")
                else campus.upload_body_limit()
                if path in ("/api/notes", "/api/task-submissions", "/api/question-bank") or path.startswith(("/api/tasks", "/api/exams"))
                else 1048576
            )
            length = headers.get("content-length", "")
            check(length.isascii() and length.isdecimal(), 411, "Content length required.")
            check(len(length) <= 10, 413, "Upload too large.")
            check(int(length) <= maximum, 413, "Upload too large.")
            if path == "/api/auth/register":
                await asyncio.to_thread(auth.auth_limit, "register", ip, 5)
            if path == "/api/auth/login":
                request.state.login_bucket = await asyncio.to_thread(
                    auth.auth_limit, "login", ip, 30
                )
            if path.startswith("/api/auth/google"):
                await asyncio.to_thread(auth.auth_limit, "google", ip, 30)
        response = await call_next(request)
    except HTTPException as exc:
        response = error(exc.status_code, exc.detail)
    except (DatabaseUnavailable, DBAPIError) as exc:
        response = (
            await missing_database(request, exc)
            if isinstance(exc, DatabaseUnavailable)
            else await database_error(request, exc)
        )
    except Exception as exc:  # noqa: BLE001 - sanitize errors at HTTP boundary
        code = (
            exc.orig.args[0] if isinstance(exc, DBAPIError) and exc.orig.args else None
        )
        logger.error("Request failed: %s (database code %s)", type(exc).__name__, code)
        response = error(500, "Unable to complete request.")
    if response.status_code == 204 and "content-type" in response.headers:
        del response.headers["content-type"]
    response.headers.update(
        {
            # Photos may be kept by the viewer's own browser for an hour.
            "Cache-Control": response.headers.get("Cache-Control", "no-store") if path.startswith("/api/photos/") else "no-store",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
        }
    )
    return response


if __name__ == "__main__":
    uvicorn.run(
        app, host="127.0.0.1", port=int(os.getenv("PORT", "3001")), access_log=False
    )
