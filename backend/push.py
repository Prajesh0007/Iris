"""Alerts on a phone or computer while Iris is closed, using the browser's own push service.

The alert carries no text. It only wakes the browser, which then asks Iris what is new with
the person's own session, so nothing about a student passes through Google, Apple or Mozilla.
"""
import base64
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from json import dumps
from urllib.parse import urlsplit

import requests
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from fastapi import APIRouter
from pydantic import Field

import features
from auth import User, digest
from db import DB, Database, Model, check, engine, env

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/push")
# Iris only ever calls the browsers' own services, never an address someone made up.
SERVICES = ("fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com")
SUFFIXES = (".push.apple.com", ".notify.windows.com", ".push.services.mozilla.com")


def encode(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def private_key(db):
    """Made once and kept in the database, so there is nothing for an administrator to set up."""
    row = db.one("SELECT private_key FROM push_keys WHERE id=1")
    if not row:
        made = ec.generate_private_key(ec.SECP256R1()).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        ).decode()
        db.run("INSERT IGNORE INTO push_keys(id,private_key) VALUES(1,%s)", made)
        row = db.one("SELECT private_key FROM push_keys WHERE id=1")
    return serialization.load_pem_private_key(row["private_key"].encode(), None)


def public_key(key):
    return encode(key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint))


def signature(key, origin):
    """The standard proof (VAPID) that an alert comes from the site the person allowed."""
    site = env("APP_URL") or "https://" + (env("VERCEL_PROJECT_PRODUCTION_URL") or env("VERCEL_URL") or "localhost")
    parts = [{"typ": "JWT", "alg": "ES256"}, {"aud": origin, "exp": int(time.time()) + 43200, "sub": site}]
    text = ".".join(encode(dumps(part, separators=(",", ":")).encode()) for part in parts)
    r, s = decode_dss_signature(key.sign(text.encode(), ec.ECDSA(hashes.SHA256())))
    return f"vapid t={text}.{encode(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))},k={public_key(key)}"


def deliver(users):
    """Wake the devices of these people. An alert that fails is never worth failing a request for."""
    users = list(users)
    if not users:
        return
    try:
        with engine.begin() as conn:
            db = Database(conn)
            if not features.ready(db):
                return
            devices = []
            for start in range(0, len(users), 500):
                chunk = users[start:start + 500]
                devices += db.all(f"SELECT digest,endpoint FROM push_devices WHERE user_id IN ({','.join(['%s'] * len(chunk))})", *chunk)
            if not devices:
                return
            key = private_key(db)
        proofs = {}
        for device in devices:
            parts = urlsplit(device["endpoint"])
            origin = f"{parts.scheme}://{parts.netloc}"
            device["proof"] = proofs.get(origin) or proofs.setdefault(origin, signature(key, origin))

        def wake(device):
            try:
                reply = requests.post(device["endpoint"], headers={"TTL": "86400", "Authorization": device["proof"]}, timeout=4, allow_redirects=False)
                return device["digest"] if reply.status_code in (404, 410) else None
            except requests.RequestException:
                return None

        # shortcut: sent before the response, about a second per hundred devices. Move to a queue beyond a few hundred.
        with ThreadPoolExecutor(20) as pool:
            gone = [key for key in pool.map(wake, devices) if key]
        if gone:
            with engine.begin() as conn:
                conn.exec_driver_sql("DELETE FROM push_devices WHERE digest=%s", [(key,) for key in gone])
    except Exception as exc:  # noqa: BLE001 - the notification itself is already saved
        logger.error("Phone alerts failed (%s)", type(exc).__name__)


class Device(Model):
    endpoint: str = Field(min_length=20, max_length=1000)


@router.get("")
def key(user: User, db: DB):
    features.require(db)
    return {"key": public_key(private_key(db))}


@router.post("", status_code=204)
def add(data: Device, user: User, db: DB):
    features.require(db)
    parts = urlsplit(data.endpoint)
    host = parts.hostname or ""
    check(parts.scheme == "https" and parts.netloc == host and (host in SERVICES or host.endswith(SUFFIXES)), 400,
          "This browser's alert service isn't supported.")
    db.run(
        "REPLACE INTO push_devices(digest,user_id,endpoint,created_at) VALUES(%s,%s,%s,UTC_TIMESTAMP())",
        digest(data.endpoint), user["id"], data.endpoint,
    )
    # Ten devices is plenty for one person. The oldest makes room.
    for row in db.all("SELECT digest FROM push_devices WHERE user_id=%s ORDER BY created_at DESC,digest LIMIT 100 OFFSET 10", user["id"]):
        db.run("DELETE FROM push_devices WHERE digest=%s", row["digest"])


@router.post("/remove", status_code=204)
def remove(data: Device, user: User, db: DB):
    features.require(db)
    db.run("DELETE FROM push_devices WHERE digest=%s AND user_id=%s", digest(data.endpoint), user["id"])
