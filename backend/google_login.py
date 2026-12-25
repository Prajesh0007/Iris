import secrets
from typing import Literal

from fastapi import APIRouter, Request, Response
from google.auth.exceptions import GoogleAuthError, TransportError
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2.id_token import verify_oauth2_token
from pydantic import Field, TypeAdapter, ValidationError

import twostep
from auth import Email, User, allowed, digest, production, session
from db import DB, Model, check, env, uid

router = APIRouter(prefix="/auth/google")
cookie_options = {
    "path": "/api/auth/google",
    "httponly": True,
    "secure": production,
    "samesite": "strict",
}
email_validator = TypeAdapter(Email)


@router.get("/config")
def config():
    return {"enabled": bool(env("GOOGLE_CLIENT_ID"))}


@router.post("/challenge")
def challenge(response: Response, db: DB):
    client_id = env("GOOGLE_CLIENT_ID")
    check(client_id, 503, "Google sign-in is unavailable.")
    nonce = secrets.token_urlsafe(32)
    db.run("DELETE FROM google_challenges WHERE expires<NOW() LIMIT 1000")
    db.run(
        "INSERT INTO google_challenges VALUES(%s,DATE_ADD(NOW(),INTERVAL 5 MINUTE))",
        digest(nonce),
    )
    response.set_cookie("iris_google_nonce", nonce, max_age=300, **cookie_options)
    return {"clientId": client_id, "nonce": nonce}


class Credential(Model):
    credential: str = Field(min_length=20, max_length=8000)
    role: Literal["teacher", "student"]


def verify_claims(data, request, db):
    client_id = env("GOOGLE_CLIENT_ID")
    check(client_id, 503, "Google sign-in is unavailable.")
    nonce = request.cookies.get("iris_google_nonce", "")
    check(len(nonce) == 43, 401, "Google sign-in expired. Please try again.")
    check(
        db.one(
            "SELECT digest FROM google_challenges WHERE digest=%s AND expires>NOW() FOR UPDATE",
            digest(nonce),
        ),
        401,
        "Google sign-in expired. Please try again.",
    )
    transport = GoogleRequest()
    try:
        claims = verify_oauth2_token(
            data.credential,
            lambda *args, **kwargs: transport(*args, **{**kwargs, "timeout": 5}),
            audience=client_id,
        )
        email = email_validator.validate_python(claims.get("email"))
    except (ValueError, ValidationError):
        check(False, 401, "Google could not verify this account.")
    except TransportError:
        check(False, 503, "Google verification is temporarily unavailable.")
    except GoogleAuthError:
        check(False, 401, "Google could not verify this account.")
    finally:
        transport.session.close()
    sub = claims.get("sub")
    check(
        claims.get("email_verified") is True
        and claims.get("nonce") == nonce
        and isinstance(sub, str)
        and 0 < len(sub) <= 255
        and sub.isascii(),
        401,
        "Google could not verify this account.",
    )
    db.run("DELETE FROM google_challenges WHERE digest=%s", digest(nonce))
    return (
        sub,
        email,
        (str(claims.get("name") or "").strip() or email.split("@")[0])[:200],
    )


@router.post("/login")
def login(data: Credential, request: Request, response: Response, db: DB):
    subject, email, name = verify_claims(data, request, db)
    user = db.one(
        "SELECT u.id,u.email,u.name,u.role,u.approved,u.suspended FROM google_identities g JOIN users u ON u.id=g.user_id WHERE g.subject=%s FOR UPDATE",
        subject,
    )
    if user is None:
        check(
            data.role == "student",
            403,
            "Link Google to an approved teacher account from your workspace.",
        )
        check(
            not db.one("SELECT id FROM users WHERE email=%s", email),
            409,
            "Sign in with your existing password, then link Google from your workspace.",
        )
        user = {
            "id": uid(),
            "email": email,
            "name": name,
            "role": "student",
            "approved": False,
        }
        db.run(
            "INSERT INTO users(id,email,name,role,password_hash) VALUES(%s,%s,%s,'student','')",
            user["id"],
            email,
            name,
        )
        db.run("INSERT INTO google_identities VALUES(%s,%s)", subject, user["id"])
    # As with a password, the account decides between student and teacher.
    check(user["role"] != "admin", 403, "This is an administrator account. Sign in at /admin.")
    response.delete_cookie("iris_google_nonce", **cookie_options)
    check(not user.get("suspended"), 403, "Your account is suspended. Contact your administrator.")
    if not allowed(user):
        return {"pending": True}
    check(not twostep.enabled(db, user["id"]), 403, "This account uses two-step sign-in. Sign in with your password and a code.")
    return session(db, user, response, request)


@router.post("/link", status_code=204)
def link(data: Credential, user: User, request: Request, response: Response, db: DB):
    subject, email, _ = verify_claims(data, request, db)
    check(
        email == user["email"],
        403,
        "Choose the Google account matching your Iris email.",
    )
    existing = db.one(
        "SELECT subject FROM google_identities WHERE user_id=%s", user["id"]
    )
    if existing:
        check(
            existing["subject"] == subject,
            409,
            "A different Google identity is already linked.",
        )
    else:
        db.run("INSERT INTO google_identities VALUES(%s,%s)", subject, user["id"])
    response.delete_cookie("iris_google_nonce", **cookie_options)
