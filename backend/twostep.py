"""Codes from an authenticator app (RFC 6238), asked for after the password."""
import base64
import hmac
import secrets
import struct
import time
from json import dumps
from urllib.parse import quote

from fastapi import APIRouter
from pydantic import Field

import auth
import features
from auth import Account, auth_limit, digest, matches
from db import DB, Model, check, parse

router = APIRouter(prefix="/auth/two-step")
STEP = 30
LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def code_at(secret, step):
    mac = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), "sha1").digest()
    start = mac[-1] & 15
    return f"{(struct.unpack('>I', mac[start:start + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def spend(db, user_id, code):
    """True when the code is right. Each code and each backup code works once."""
    row = db.one("SELECT secret,last_step,backup_codes FROM two_step WHERE user_id=%s FOR UPDATE", user_id)
    code = "".join(letter for letter in code.upper() if letter.isalnum())
    current = int(time.time()) // STEP
    for step in (current - 1, current, current + 1):
        # A phone clock may be half a minute out.
        if step > row["last_step"] and hmac.compare_digest(code_at(row["secret"], step).encode(), code.encode()):
            db.run("UPDATE two_step SET last_step=%s WHERE user_id=%s", step, user_id)
            return True
    backups = parse(row["backup_codes"])
    if digest(code) in backups:
        db.run("UPDATE two_step SET backup_codes=%s WHERE user_id=%s", dumps([b for b in backups if b != digest(code)]), user_id)
        return True
    return False


def enabled(db, user_id):
    return bool(features.ready(db) and db.one("SELECT 1 FROM two_step WHERE user_id=%s AND confirmed", user_id))


@router.get("")
def status(user: Account, db: DB):
    row = features.ready(db) and db.one("SELECT backup_codes FROM two_step WHERE user_id=%s AND confirmed", user["id"])
    state = {"on": bool(row), "backupCodes": len(parse(row["backup_codes"])) if row else 0}
    # Tells the administrator's screen to ask for it before anything else.
    return state | {"required": True} if user["role"] == "admin" and auth.admin_two_step and features.ready(db) else state


class Confirmation(Model):
    password: str = Field(min_length=1, max_length=72)
    code: str = Field(default="", max_length=20)


def check_password(db, user, password):
    auth_limit("two-step-setup", user["id"], 10)
    row = db.one("SELECT password_hash FROM users WHERE id=%s FOR UPDATE", user["id"])
    check(row["password_hash"], 409, "This account signs in with Google. Ask an administrator for a password link first.")
    check(matches(password, row["password_hash"]), 403, "Your password is incorrect.")


@router.post("/start")
def start(data: Confirmation, user: Account, db: DB):
    features.require(db)
    check_password(db, user, data.password)
    check(not enabled(db, user["id"]), 409, "Two-step sign-in is already on.")
    secret = base64.b32encode(secrets.token_bytes(20)).decode()
    db.run("REPLACE INTO two_step(user_id,secret,backup_codes) VALUES(%s,%s,'[]')", user["id"], secret)
    label = quote(f"Iris:{user['email']}")
    return {"secret": secret, "address": f"otpauth://totp/{label}?secret={secret}&issuer=Iris"}


class Code(Model):
    code: str = Field(min_length=6, max_length=20)


@router.post("/confirm")
def confirm(data: Code, user: Account, db: DB):
    """Nothing is asked at sign-in until one code has proved that the app is set up."""
    features.require(db)
    auth_limit("two-step", user["id"], 8)
    check(db.one("SELECT 1 FROM two_step WHERE user_id=%s AND NOT confirmed", user["id"]), 409, "Start again.")
    check(spend(db, user["id"], data.code), 400, "That code isn’t right. Check that your phone’s clock is set automatically.")
    codes = ["".join(secrets.choice(LETTERS) for _ in range(10)) for _ in range(8)]
    db.run("UPDATE two_step SET confirmed=TRUE,backup_codes=%s WHERE user_id=%s", dumps([digest(code) for code in codes]), user["id"])
    return {"backupCodes": [code[:5] + "-" + code[5:] for code in codes]}


@router.post("/off", status_code=204)
def turn_off(data: Confirmation, user: Account, db: DB):
    features.require(db)
    check_password(db, user, data.password)
    check(enabled(db, user["id"]), 409, "Two-step sign-in is already off.")
    auth_limit("two-step", user["id"], 8)
    check(spend(db, user["id"], data.code), 403, "That code isn’t right.")
    db.run("DELETE FROM two_step WHERE user_id=%s", user["id"])
