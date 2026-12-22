import asyncio
import logging
import os
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError, IntegrityError

import assessments
import auth
import campus
import google_login
from db import DatabaseUnavailable, check, engine, migrate

logger = logging.getLogger(__name__)


def sweep(cleanup):
    if cleanup:
        with engine.begin() as conn:
            conn.exec_driver_sql("DELETE FROM sessions WHERE expires<NOW()")
    assessments.expire()


async def maintenance():
    cycle = 0
    while True:
        await asyncio.sleep(15)
        cycle += 1
        try:
            await asyncio.to_thread(sweep, cycle % 240 == 0)
        except Exception as exc:  # noqa: BLE001 - keep expiry worker alive
            logger.error("Assessment cleanup failed: %s", type(exc).__name__)


@asynccontextmanager
async def lifespan(app):
    # Run schema migration as a separate release step on serverless deployments.
    if os.getenv("VERCEL") == "1":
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
for routes in (auth.router, google_login.router, assessments.router, campus.router):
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


@app.get("/api/health")
def health():
    with engine.connect() as connection:
        connection.exec_driver_sql("SELECT id FROM users LIMIT 0")
        connection.exec_driver_sql("SELECT bucket FROM auth_limits LIMIT 0")
        connection.exec_driver_sql("SELECT email FROM class_members LIMIT 0")
        connection.exec_driver_sql("SELECT answer_revision FROM attempts LIMIT 0")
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
                4096
                if path.startswith("/api/auth/")
                else 8388608
                if path in ("/api/tasks", "/api/notes", "/api/task-submissions")
                else 1048576
            )
            length = headers.get("content-length", "")
            check(length.isdecimal(), 411, "Content length required.")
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
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
        }
    )
    return response


if __name__ == "__main__":
    uvicorn.run(
        app, host="127.0.0.1", port=int(os.getenv("PORT", "3001")), access_log=False
    )
