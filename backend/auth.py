import hashlib
import ipaddress
import re
import secrets
import threading
import time
from typing import Annotated, Literal

import bcrypt
from fastapi import APIRouter, Depends, Request, Response
from pydantic import AfterValidator, EmailStr, Field

import features
import mail
from db import DB, Model, Title, check, engine, env, uid

router = APIRouter(prefix="/auth")
production = env("NODE_ENV") == "production" or env("VERCEL") == "1"
approval = production or env("REQUIRE_STUDENT_APPROVAL") == "true"
admin_two_step = production or env("REQUIRE_ADMIN_TWO_STEP") == "true"
Email = Annotated[EmailStr, Field(max_length=254), AfterValidator(str.lower)]
dummy = bcrypt.hashpw(secrets.token_bytes(32), bcrypt.gensalt())


class Login(Model):
    email: Email
    password: str = Field(min_length=1, max_length=72)
    role: Literal["teacher", "student", "admin"]
    # From an authenticator app, when the account asks for one.
    code: str = Field(default="", max_length=20)


class Register(Login):
    name: Title
    role: Literal["student"]
    password: str = Field(min_length=12, max_length=72)


COMMON = ("password", "qwerty", "qwertyuiop", "letmein", "welcome", "iloveyou", "abc", "admin", "administrator", "iris")


def hash_password(password, *personal):
    """Validate a new password, then hash it."""
    check(len(password.encode()) <= 72, 400, "Use at most 72 bytes")
    lowered = password.casefold()
    check(len(set(lowered)) >= 5, 400, "Use a password with more varied characters.")
    # Strip digits and symbols so "Password123456!" is still recognised.
    core = re.sub(r"[\W\d_]+", "", lowered)
    check(core, 400, "Include some letters in your password.")
    check(
        not any(core in (word, word * 2) for word in COMMON),
        400,
        "This password is too common. Choose a longer phrase.",
    )
    names = {part.casefold() for value in personal for part in re.split(r"[@\s]", value)[:1]}
    check(
        not any(len(name) >= 4 and core == re.sub(r"[\W\d_]+", "", name) for name in names),
        400,
        "Do not use your name or email address as your password.",
    )
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def matches(password, hashed):
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode() if hashed else dummy) and bool(hashed)
    except ValueError:
        return False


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


BROWSERS = (("Edg", "Edge"), ("OPR", "Opera"), ("Firefox", "Firefox"), ("Chrome", "Chrome"), ("Safari", "Safari"))
SYSTEMS = (("Windows", "Windows"), ("Android", "Android"), ("iPhone", "iPhone"), ("iPad", "iPad"), ("Mac OS", "macOS"), ("CrOS", "ChromeOS"), ("Linux", "Linux"))


def device(request):
    """Coarse label for the account page. The full user agent is not stored."""
    agent = request.headers.get("user-agent", "")
    browser = next((name for key, name in BROWSERS if key in agent), "Unknown browser")
    system = next((name for key, name in SYSTEMS if key in agent), "")
    return browser + (" on " + system if system else "")


def session(db, user, response, request):
    # Retire the browser's previous session before replacing its cookie.
    previous = request.cookies.get("iris_session")
    if previous:
        db.run("DELETE FROM sessions WHERE digest=%s", digest(previous))
    token = secrets.token_hex(32)
    # An administrator's session opens everything, so it ends sooner.
    hours = 2 if user["role"] == "admin" else 8
    db.run(
        "INSERT INTO sessions VALUES(%s,%s,DATE_ADD(NOW(),INTERVAL %s HOUR))",
        digest(token),
        user["id"],
        hours,
    )
    if features.ready(db):
        db.run(
            "INSERT INTO session_details(digest,created_at,device) VALUES(%s,UTC_TIMESTAMP(),%s)",
            digest(token),
            device(request),
        )
    response.set_cookie(
        "iris_session",
        token,
        max_age=hours * 3600,
        path="/api",
        httponly=True,
        secure=production,
        samesite="strict",
    )
    return {"user": public(user)}


@router.post("/register", status_code=201)
def register(data: Register, db: DB, response: Response, request: Request):
    hashed = hash_password(data.password, data.email, data.name)
    user = {"id": uid(), "name": data.name, "email": data.email, "role": "student"}
    db.run(
        "INSERT INTO users(id,name,email,password_hash,role) VALUES(%s,%s,%s,%s,%s)",
        user["id"],
        data.name,
        data.email,
        hashed,
        "student",
    )
    if approval:
        # Imported here because notifications depends on this module.
        from notifications import send_grouped

        for admin in db.all("SELECT id FROM users WHERE role='admin' AND NOT suspended"):
            send_grouped(
                db, admin["id"], "registrations", "account",
                lambda n: f"{n} new account{'s' if n > 1 else ''} awaiting approval", "Accounts",
            )
        return {"pending": True}
    return session(db, user, response, request)


@router.post("/login")
def login(data: Login, db: DB, response: Response, request: Request):
    bucket = auth_limit("email", data.email, 8)
    user = db.one(
        "SELECT id,name,email,role,password_hash,approved,suspended FROM users WHERE email=%s",
        data.email,
    )
    valid = matches(data.password, user["password_hash"] if user else "")
    check(valid and user, 401, "Check your email and password.")
    # The account decides whether this is a student or a teacher. Only administrators sign in elsewhere.
    check(
        (data.role == "admin") == (user["role"] == "admin"),
        403,
        "This is an administrator account. Sign in at /admin."
        if user["role"] == "admin"
        else f"This is a {user['role']} account. Sign in from the main Iris page.",
    )
    # Serialize session issuance with administrator role changes.
    current_user = db.one(
        "SELECT id,name,email,role,password_hash,approved,suspended FROM users WHERE id=%s FOR UPDATE",
        user["id"],
    )
    check(current_user == user, 401, "Account changed. Please sign in again.")
    check(not user["suspended"], 403, "Your account is suspended. Contact your administrator.")
    check(allowed(user), 403, "Ask an administrator to approve your account.")
    # Imported here because twostep depends on this module.
    import twostep

    if twostep.enabled(db, user["id"]):
        if not data.code.strip():
            release_login_limit(bucket)
            return {"codeNeeded": True}
        auth_limit("two-step", user["id"], 8)
        check(twostep.spend(db, user["id"], data.code), 401, "That code isn’t right or was already used. Wait for the next one.")
    result = session(db, user, response, request)
    if user["role"] == "admin":
        # Imported here because administration depends on this module.
        from administration import audit

        failed = db.one("SELECT hits FROM auth_limits WHERE bucket=%s", bucket)["hits"] > 1
        audit(db, user, user["email"], "signed_in_after_failed_tries" if failed else "signed_in")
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
        user and user["role"] in ("student", "teacher", "admin", "parent") and allowed(user),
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


def recent(db, request):
    """Whether this browser's password was given in the last 15 minutes."""
    return bool(db.one(
        "SELECT 1 FROM session_details WHERE digest=%s AND created_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 15 MINUTE)",
        digest(request.cookies.get("iris_session", "")),
    ))


class Confirm(Model):
    password: str = Field(min_length=1, max_length=72)


@router.post("/confirm")
def confirm_identity(data: Confirm, user: Account, db: DB, response: Response, request: Request):
    """Give the password again before a powerful action. The old session is replaced by a fresh one."""
    bucket = auth_limit("confirm", user["id"], 8)
    row = db.one("SELECT password_hash FROM users WHERE id=%s FOR UPDATE", user["id"])
    check(matches(data.password, row["password_hash"]), 403, "Your password is incorrect.")
    result = session(db, user, response, request)
    release_login_limit(bucket)
    return result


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


class PasswordChange(Model):
    current: str = Field(min_length=1, max_length=72)
    password: str = Field(min_length=12, max_length=72)


@router.post("/password", status_code=204)
def change_password(data: PasswordChange, user: Account, db: DB, request: Request):
    bucket = auth_limit("password", user["id"], 8)
    row = db.one("SELECT password_hash FROM users WHERE id=%s FOR UPDATE", user["id"])
    check(row["password_hash"], 409, "This account signs in with Google. Ask an administrator for a password link.")
    check(matches(data.current, row["password_hash"]), 403, "Your current password is incorrect.")
    check(data.password != data.current, 400, "Choose a password you are not already using.")
    db.run("UPDATE users SET password_hash=%s WHERE id=%s", hash_password(data.password, user["email"], user["name"]), user["id"])
    db.run("DELETE FROM sessions WHERE user_id=%s AND digest<>%s", user["id"], digest(request.cookies["iris_session"]))
    if features.ready(db):
        # A link issued earlier must not undo the password chosen now.
        db.run("DELETE FROM password_resets WHERE user_id=%s", user["id"])
    release_login_limit(bucket)


def new_reset_token(db, user_id, hours=24):
    """Replace any earlier password link. Only a digest of the token is stored."""
    token = secrets.token_urlsafe(32)
    db.run("DELETE FROM password_resets WHERE user_id=%s", user_id)
    db.run("""INSERT INTO password_resets(user_id,token_digest,created_at,expires_at)
        VALUES(%s,%s,UTC_TIMESTAMP(),DATE_ADD(UTC_TIMESTAMP(),INTERVAL %s HOUR))""", user_id, digest(token), hours)
    return token


class ForgottenPassword(Model):
    email: Email


@router.post("/forgot", status_code=204)
def forgot_password(data: ForgottenPassword, request: Request, db: DB):
    """Email a password link. The answer is the same whether or not the account exists."""
    auth_limit("forgot", address(request), 5)
    auth_limit("forgot-email", data.email, 3)
    check(mail.enabled(), 503, "Ask your Iris administrator for a password link.")
    features.require(db)
    user = db.one(
        "SELECT id,email FROM users WHERE email=%s AND role<>'admin' AND NOT suspended FOR UPDATE",
        data.email,
    )
    if user:
        token = new_reset_token(db, user["id"])
        # Release the account before waiting for the mail server.
        db.run("COMMIT")
        mail.send(
            user["email"],
            "Choose a new Iris password",
            "Someone asked to reset the password for your Iris account. If it was you, open this link"
            " within 24 hours. It works once. If it wasn't you, ignore this email: your password has not changed.",
            "password-reset=" + token,
        )


class PasswordReset(Model):
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    email: Email
    password: str = Field(min_length=12, max_length=72)


@router.post("/reset", status_code=204)
def reset_password(data: PasswordReset, request: Request, db: DB):
    """Redeem a single-use link that was emailed or issued by an administrator."""
    auth_limit("reset", address(request), 10)
    features.require(db)
    row = db.one(
        """SELECT r.user_id,u.email,u.name FROM password_resets r JOIN users u ON u.id=r.user_id
        WHERE r.token_digest=%s AND r.expires_at>UTC_TIMESTAMP()
          AND u.role<>'admin' AND NOT u.suspended FOR UPDATE""",
        digest(data.token),
    )
    check(row and row["email"].lower() == data.email, 400, "This link is invalid, expired or already used.")
    db.run("UPDATE users SET password_hash=%s WHERE id=%s", hash_password(data.password, row["email"], row["name"]), row["user_id"])
    db.run("DELETE FROM password_resets WHERE user_id=%s", row["user_id"])
    db.run("DELETE FROM sessions WHERE user_id=%s", row["user_id"])


@router.get("/sessions")
def sessions(user: Account, db: DB, request: Request):
    details = features.ready(db)
    rows = db.all(
        "SELECT s.digest," + ("d.created_at,d.device" if details else "NULL created_at,NULL device")
        + " FROM sessions s" + (" LEFT JOIN session_details d ON d.digest=s.digest" if details else "")
        + " WHERE s.user_id=%s AND s.expires>NOW() ORDER BY s.expires DESC LIMIT 50",
        user["id"],
    )
    current_digest = digest(request.cookies["iris_session"])
    return [
        {
            # A prefix of the digest identifies the row and cannot be used to sign in.
            "id": row["digest"][:16],
            "device": row["device"] or "Unknown device",
            "createdAt": row["created_at"].isoformat() + "Z" if row["created_at"] else None,
            "current": row["digest"] == current_digest,
        }
        for row in rows
    ]


class SessionSelection(Model):
    id: str | None = Field(default=None, pattern=r"^[0-9a-f]{16}$")


@router.post("/sessions/revoke", status_code=204)
def revoke_sessions(data: SessionSelection, user: Account, db: DB, request: Request):
    """End one other session, or every other session when no id is given."""
    db.run(
        "DELETE FROM sessions WHERE user_id=%s AND digest<>%s AND digest LIKE %s",
        user["id"],
        digest(request.cookies["iris_session"]),
        (data.id or "") + "%",
    )
