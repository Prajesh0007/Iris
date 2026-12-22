import hashlib
import ipaddress
import secrets
import threading
import time
from typing import Annotated, Literal

import bcrypt
from fastapi import APIRouter, Depends, Request, Response
from pydantic import AfterValidator, EmailStr, Field

from db import DB, Model, Title, check, engine, env, uid

router = APIRouter(prefix="/auth")
production = env("NODE_ENV") == "production" or env("VERCEL") == "1"
approval = production or env("REQUIRE_STUDENT_APPROVAL") == "true"
Email = Annotated[EmailStr, Field(max_length=254), AfterValidator(str.lower)]
dummy = bcrypt.hashpw(secrets.token_bytes(32), bcrypt.gensalt())


class Login(Model):
    email: Email
    password: str = Field(min_length=1, max_length=72)
    role: Literal["teacher", "student", "admin"]


class Register(Login):
    name: Title
    role: Literal["student"]
    password: str = Field(min_length=12, max_length=72)


# Fixed windows for the single-worker deployment. Reserve before expensive hashing.
_counts = {}
_lock = threading.Lock()


def limit(key, maximum, seconds=900):
    now = time.monotonic()
    with _lock:
        if len(_counts) > 5000:
            for k in [k for k, v in _counts.items() if v[0] <= now]:
                del _counts[k]
        if key not in _counts or _counts[key][0] <= now:
            _counts[key] = [now + seconds, 0]
        bucket = _counts[key]
        check(bucket[1] < maximum, 429, "Too many attempts. Please try again later.")
        bucket[1] += 1
        return bucket


def auth_limit(scope, value, maximum, seconds=900):
    window = int(time.time()) // seconds
    key = digest(f"{scope}:{window}:{value}")
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO auth_limits VALUES (%s,1,%s) ON DUPLICATE KEY UPDATE hits=LEAST(hits+1,%s)",
            (key, (window + 1) * seconds, maximum + 1),
        )
        hits = conn.exec_driver_sql(
            "SELECT hits FROM auth_limits WHERE bucket=%s", (key,)
        ).scalar_one()
        if hits == 1 and secrets.randbelow(100) == 0:
            conn.exec_driver_sql(
                "DELETE FROM auth_limits WHERE expires<UNIX_TIMESTAMP() LIMIT 1000"
            )
    check(hits <= maximum, 429, "Too many attempts. Please try again later.")
    return key


def release_login_limit(key):
    # The successful login releases only its reservation in the active window.
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "UPDATE auth_limits SET hits=GREATEST(hits-1,0) WHERE bucket=%s", (key,)
        )


def address(request):
    host = request.client.host if request.client else ""
    if env("VERCEL") == "1":
        host = request.headers.get("x-vercel-forwarded-for", host)
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return "unknown"
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return (
        str(ipaddress.ip_network(f"{ip}/56", strict=False))
        if ip.version == 6
        else str(ip)
    )


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def public(user):
    return {key: user[key] for key in ("id", "name", "email", "role")}


def allowed(user):
    return not user.get("suspended", False) and (user["approved"] or (user["role"] == "student" and not approval))


def session(db, user, response, request):
    # Retire the browser's previous session before replacing its cookie.
    previous = request.cookies.get("iris_session")
    if previous:
        db.run("DELETE FROM sessions WHERE digest=%s", digest(previous))
    token = secrets.token_hex(32)
    db.run(
        "INSERT INTO sessions VALUES(%s,%s,DATE_ADD(NOW(),INTERVAL 8 HOUR))",
        digest(token),
        user["id"],
    )
    response.set_cookie(
        "iris_session",
        token,
        max_age=28800,
        path="/api",
        httponly=True,
        secure=production,
        samesite="strict",
    )
    return {"user": public(user)}


@router.post("/register", status_code=201)
def register(data: Register, db: DB, response: Response, request: Request):
    check(len(data.password.encode()) <= 72, 400, "Use at most 72 bytes")
    user = {"id": uid(), "name": data.name, "email": data.email, "role": "student"}
    hashed = bcrypt.hashpw(data.password.encode(), bcrypt.gensalt()).decode()
    db.run(
        "INSERT INTO users(id,name,email,password_hash,role) VALUES(%s,%s,%s,%s,%s)",
        user["id"],
        data.name,
        data.email,
        hashed,
        "student",
    )
    return {"pending": True} if approval else session(db, user, response, request)


@router.post("/login")
def login(data: Login, db: DB, response: Response, request: Request):
    bucket = auth_limit("email", data.email, 8)
    user = db.one(
        "SELECT id,name,email,role,password_hash,approved,suspended FROM users WHERE email=%s",
        data.email,
    )
    try:
        valid = bcrypt.checkpw(
            data.password.encode(),
            user["password_hash"].encode() if user and user["password_hash"] else dummy,
        )
    except ValueError:
        valid = False
    check(
        valid and user and data.role == user["role"],
        401,
        "Check your email, password and selected role.",
    )
    # Serialize session issuance with administrator role changes.
    current_user = db.one(
        "SELECT id,name,email,role,password_hash,approved,suspended FROM users WHERE id=%s FOR UPDATE",
        user["id"],
    )
    check(current_user == user, 401, "Account changed. Please sign in again.")
    check(not user["suspended"], 403, "Your account is suspended. Contact your administrator.")
    check(allowed(user), 403, "Ask an administrator to approve your account.")
    result = session(db, user, response, request)
    release_login_limit(bucket)
    release_login_limit(request.state.login_bucket)
    return result


def current(request: Request, db: DB):
    token = request.cookies.get("iris_session", "")
    check(len(token) == 64, 401, "Please sign in.")
    user = db.one(
        "SELECT u.id,u.name,u.email,u.role,u.approved,u.suspended FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=%s AND s.expires>NOW()",
        digest(token),
    )
    check(
        user and user["role"] in ("student", "teacher", "admin") and allowed(user),
        401,
        "Please sign in.",
    )
    limit(("account", user["id"]), 240, 60)
    return public(user)


Account = Annotated[dict, Depends(current)]


def academic_account(user: Account):
    check(user["role"] in ("student", "teacher"), 403, "Academic account required.")
    return user


User = Annotated[dict, Depends(academic_account)]


def teacher(user: User):
    check(user["role"] == "teacher", 403, "Teacher access required")
    return user


def student(user: User):
    check(user["role"] == "student", 403, "Student access required")
    return user


Teacher = Annotated[dict, Depends(teacher)]
Student = Annotated[dict, Depends(student)]


@router.get("/me")
def me(user: Account):
    return {"user": user}


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: DB):
    db.run(
        "DELETE FROM sessions WHERE digest=%s",
        digest(request.cookies.get("iris_session", "")),
    )
    response.delete_cookie(
        "iris_session", path="/api", secure=production, httponly=True, samesite="strict"
    )
