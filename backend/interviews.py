"""Live interviews: one teacher and one student in a shared room beside their video call.

The room is read every couple of seconds. Only the person holding the editor can
change the code, so two people typing can never overwrite each other.
"""
from datetime import UTC, datetime, timedelta
from json import dumps
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import AwareDatetime, Field, StrictInt, StringConstraints

import features
from auth import Email, Teacher, User, approval
from db import DB, Model, Title, check, parse, uid
from notifications import send

router = APIRouter(prefix="/live")
Prompt = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Link = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500, pattern=r"^(https://[^\s<>\"]+)?$")]
SKILLS = ("communication", "problemSolving", "technical")


class Plan(Model):
    title: Title
    role: Title
    candidate: Email
    startsAt: AwareDatetime
    minutes: StrictInt = Field(ge=5, le=240)
    meetingUrl: Link = ""
    language: Literal["python", "javascript", "java", "cpp", "c"] | None = None
    prompts: list[Prompt] = Field(min_length=1, max_length=20)


def stamp(value):
    return value.isoformat() + "Z" if value else None


def person(db, email):
    row = db.one(
        "SELECT id,name FROM users WHERE email=%s AND role='student' AND NOT suspended" + (" AND approved" if approval else ""),
        email,
    )
    check(row, 400, "Choose a student who has an active Iris account.")
    return row


def values(data):
    return (
        data.title, data.role, data.startsAt.astimezone(UTC).replace(tzinfo=None), data.minutes,
        data.meetingUrl, data.language, dumps(data.prompts),
    )


def when(data):
    return data.startsAt.astimezone(UTC).strftime("%d %b %Y, %H:%M UTC")


@router.get("")
def rooms(user: User, db: DB):
    if not features.ready(db):
        return []
    side = "owner_id" if user["role"] == "teacher" else "candidate_id"
    rows = db.all(
        f"""SELECT l.id,l.title,l.role,l.starts_at startsAt,l.minutes,l.state,l.language,l.shared,
        JSON_LENGTH(l.prompts) count,o.name teacher,c.name student,c.email FROM live_interviews l
        JOIN users o ON o.id=l.owner_id JOIN users c ON c.id=l.candidate_id
        WHERE l.{side}=%s ORDER BY l.starts_at DESC LIMIT 300""",
        user["id"],
    )
    for row in rows:
        row["startsAt"] = stamp(row["startsAt"])
        row["shared"] = bool(row["shared"])
    return rows


@router.post("", status_code=201)
def schedule(data: Plan, user: Teacher, db: DB):
    features.require(db)
    check(data.startsAt > datetime.now(UTC) - timedelta(minutes=5), 400, "Choose a time in the future.")
    candidate = person(db, data.candidate)
    key = uid()
    db.run(
        """INSERT INTO live_interviews(id,owner_id,candidate_id,title,role,starts_at,minutes,meeting_url,language,prompts,code,notes,feedback)
        VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'','','')""",
        key, user["id"], candidate["id"], *values(data),
    )
    send(db, [candidate["id"]], "assessment", "Live interview: " + data.title, when(data), "Interviews")
    return {"id": key}


def room(db, key, user, lock=False):
    row = db.one("SELECT * FROM live_interviews WHERE id=%s" + (" FOR UPDATE" if lock else ""), key)
    check(row and user["id"] in (row["owner_id"], row["candidate_id"]), 404, "Interview not found.")
    return row


@router.put("/{key}", status_code=204)
def reschedule(key: str, data: Plan, user: Teacher, db: DB):
    features.require(db)
    current = room(db, key, user, lock=True)
    check(current["state"] == "scheduled", 409, "This interview has already started.")
    candidate = person(db, data.candidate)
    db.run(
        """UPDATE live_interviews SET candidate_id=%s,title=%s,role=%s,starts_at=%s,minutes=%s,meeting_url=%s,
        language=%s,prompts=%s WHERE id=%s""",
        candidate["id"], *values(data), key,
    )
    moved = candidate["id"] != current["candidate_id"]
    if moved:
        send(db, [current["candidate_id"]], "assessment", "Interview cancelled: " + current["title"], "", "Interviews")
    send(db, [candidate["id"]], "assessment", ("Live interview: " if moved else "Interview updated: ") + data.title, when(data), "Interviews")


@router.delete("/{key}", status_code=204)
def cancel(key: str, user: Teacher, db: DB):
    features.require(db)
    current = room(db, key, user, lock=True)
    check(current["state"] == "scheduled", 409, "This interview has already started, so its record is kept.")
    db.run("DELETE FROM live_interviews WHERE id=%s", key)
    send(db, [current["candidate_id"]], "assessment", "Interview cancelled: " + current["title"], "", "Interviews")


@router.get("/{key}")
def view(key: str, user: User, db: DB):
    features.require(db)
    row = room(db, key, user)
    teacher = user["id"] == row["owner_id"]
    db.run(f"UPDATE live_interviews SET {'owner' if teacher else 'candidate'}_seen=UTC_TIMESTAMP() WHERE id=%s", key)
    other = row["candidate_seen" if teacher else "owner_seen"]
    prompts = parse(row["prompts"])
    people = db.one(
        "SELECT o.name teacher,c.name student,c.email FROM users o JOIN users c ON c.id=%s WHERE o.id=%s",
        row["candidate_id"], row["owner_id"],
    )
    now = datetime.now(UTC).replace(tzinfo=None)
    result = {
        "id": key, "title": row["title"], "role": row["role"], "minutes": row["minutes"], "state": row["state"],
        "startsAt": stamp(row["starts_at"]), "startedAt": stamp(row["started_at"]), "endedAt": stamp(row["ended_at"]),
        "meetingUrl": row["meeting_url"], "language": row["language"], "code": row["code"], "revision": row["revision"],
        "editor": row["editor"], "current": row["current_prompt"], "count": len(prompts), **people,
        "otherHere": bool(other and (now - other).total_seconds() < 12), "shared": bool(row["shared"]),
        # Students see each question only when the teacher reaches it.
        "prompt": prompts[row["current_prompt"]] if row["state"] != "scheduled" else None,
    }
    if teacher:
        result.update(prompts=prompts, notes=row["notes"])
    if teacher or row["shared"]:
        result.update(scores=parse(row["scores"]), feedback=row["feedback"])
    return result


@router.post("/{key}/start", status_code=204)
def begin(key: str, user: Teacher, db: DB):
    features.require(db)
    current = room(db, key, user, lock=True)
    check(current["state"] == "scheduled", 409, "This interview has already started.")
    db.run("UPDATE live_interviews SET state='live',started_at=UTC_TIMESTAMP() WHERE id=%s", key)
    send(db, [current["candidate_id"]], "assessment", "Your interview has started: " + current["title"], "Open Interviews to join.", "Interviews")


class Change(Model):
    code: str | None = Field(default=None, max_length=20000)
    current: StrictInt | None = Field(default=None, ge=0, le=19)
    editor: Literal["student", "teacher"] | None = None
    notes: str | None = Field(default=None, max_length=20000)


@router.post("/{key}/change")
def change(key: str, data: Change, user: User, db: DB):
    features.require(db)
    row = room(db, key, user, lock=True)
    side = "teacher" if user["id"] == row["owner_id"] else "student"
    if data.current is not None or data.editor or data.notes is not None:
        check(side == "teacher", 403, "Teacher access required")
    if data.notes is not None:
        # Private notes can still be tidied up after the call.
        db.run("UPDATE live_interviews SET notes=%s WHERE id=%s", data.notes, key)
    if data.code is None and data.current is None and not data.editor:
        return {"revision": row["revision"]}
    check(row["state"] == "live", 409, "This interview is not running.")
    if data.current is not None:
        check(data.current < len(parse(row["prompts"])), 400, "Unknown question.")
        db.run("UPDATE live_interviews SET current_prompt=%s WHERE id=%s", data.current, key)
    if data.editor:
        db.run("UPDATE live_interviews SET editor=%s WHERE id=%s", data.editor, key)
    if data.code is None:
        return {"revision": row["revision"]}
    check(row["editor"] == side, 409, "The other person has the editor now.")
    db.run("UPDATE live_interviews SET code=%s,revision=revision+1 WHERE id=%s", data.code, key)
    return {"revision": row["revision"] + 1}


Mark = Annotated[int, Field(strict=True, ge=1, le=5)]


class Outcome(Model):
    communication: Mark
    problemSolving: Mark
    technical: Mark
    feedback: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=5000)]
    share: bool = True


@router.post("/{key}/finish", status_code=204)
def finish(key: str, data: Outcome, user: Teacher, db: DB):
    """End the call, or correct the outcome afterwards."""
    features.require(db)
    row = room(db, key, user, lock=True)
    check(row["state"] != "scheduled", 409, "Start the interview first.")
    db.run(
        """UPDATE live_interviews SET state='ended',ended_at=COALESCE(ended_at,UTC_TIMESTAMP()),scores=%s,feedback=%s,shared=%s WHERE id=%s""",
        dumps({skill: getattr(data, skill) for skill in SKILLS}), data.feedback, data.share, key,
    )
    if data.share:
        send(db, [row["candidate_id"]], "result", "Interview feedback: " + row["title"], "Open Interviews to read it.", "Interviews")
