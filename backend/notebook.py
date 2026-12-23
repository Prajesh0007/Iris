"""Private study notes. Every query is scoped to the signed-in account."""
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import Field, StringConstraints

import features
from auth import User
from db import DB, Model, Title, check, uid

router = APIRouter(prefix="/notebook")
LIMIT = 300


class Entry(Model):
    title: Title
    body: str = Field(default="", max_length=20000)
    color: Literal["plain", "mist", "stone", "iris", "sky"] = "plain"
    pinned: bool = False
    subject: Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)] = ""


@router.get("")
def entries(user: User, db: DB):
    features.require(db)
    rows = db.all(
        """SELECT e.id,title,body,color,pinned,updated_at updatedAt,COALESCE(p.subject,'') subject,
        COALESCE(p.known,0) known,COALESCE(p.missed,0) missed,p.last_known lastKnown
        FROM notebook_entries e LEFT JOIN notebook_progress p ON p.entry_id=e.id
        WHERE user_id=%s ORDER BY pinned DESC,updated_at DESC,e.id LIMIT %s""",
        user["id"],
        LIMIT,
    )
    for row in rows:
        row["pinned"] = bool(row["pinned"])
        row["lastKnown"] = None if row["lastKnown"] is None else bool(row["lastKnown"])
        row["updatedAt"] = row["updatedAt"].isoformat() + "Z"
    return rows


@router.post("", status_code=201)
def add(data: Entry, user: User, db: DB):
    features.require(db)
    # Lock the owner so parallel requests cannot pass the limit together.
    db.one("SELECT id FROM users WHERE id=%s FOR UPDATE", user["id"])
    total = db.one("SELECT COUNT(*) total FROM notebook_entries WHERE user_id=%s", user["id"])["total"]
    check(total < LIMIT, 409, f"Your notebook holds {LIMIT} notes. Delete one to add another.")
    key = uid()
    db.run(
        """INSERT INTO notebook_entries(id,user_id,title,body,color,pinned,created_at,updated_at)
        VALUES(%s,%s,%s,%s,%s,%s,UTC_TIMESTAMP(),UTC_TIMESTAMP(6))""",
        key, user["id"], data.title, data.body, data.color, data.pinned,
    )
    save_subject(db, key, data.subject)
    return {"id": key}


def save_subject(db, key, subject):
    db.run(
        "INSERT INTO notebook_progress(entry_id,subject) VALUES(%s,%s) ON DUPLICATE KEY UPDATE subject=VALUES(subject)",
        key, subject,
    )


def owned(db, key, user):
    check(
        db.one("SELECT id FROM notebook_entries WHERE id=%s AND user_id=%s FOR UPDATE", key, user["id"]),
        404,
        "Note not found.",
    )


@router.put("/{key}", status_code=204)
def change(key: str, data: Entry, user: User, db: DB):
    features.require(db)
    owned(db, key, user)
    db.run(
        "UPDATE notebook_entries SET title=%s,body=%s,color=%s,pinned=%s,updated_at=UTC_TIMESTAMP(6) WHERE id=%s",
        data.title, data.body, data.color, data.pinned, key,
    )
    save_subject(db, key, data.subject)


class Recall(Model):
    known: bool


@router.post("/{key}/recall", status_code=204)
def recall(key: str, data: Recall, user: User, db: DB):
    """Remember whether a revision card was answered, so practice can start with the hard ones."""
    features.require(db)
    owned(db, key, user)
    column = "known" if data.known else "missed"
    db.run(
        f"""INSERT INTO notebook_progress(entry_id,{column},last_known) VALUES(%s,1,%s)
        ON DUPLICATE KEY UPDATE {column}={column}+1,last_known=VALUES(last_known)""",
        key, data.known,
    )


@router.delete("/{key}", status_code=204)
def delete(key: str, user: User, db: DB):
    features.require(db)
    owned(db, key, user)
    db.run("DELETE FROM notebook_entries WHERE id=%s", key)
