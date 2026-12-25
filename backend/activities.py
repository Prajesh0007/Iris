"""Checking in with a changing code, quick polls, project groups and comments on handed-in files."""
import hmac
import secrets
import time
from datetime import date
from json import dumps
from typing import Annotated

from fastapi import APIRouter
from pydantic import Field, StrictInt, StringConstraints

import features
from auth import Email, Student, Teacher, User, auth_limit
from campus import check_owner, names_by_email
from classroom import managed_class
from db import DB, Model, Title, check, parse, uid
from notifications import ids_by_email, send, student_ids

router = APIRouter()


# Checking in

STEP = 10


def checkin_code(secret, step):
    return hmac.new(secret.encode(), str(step).encode(), "sha256").hexdigest()[:12]


class CheckIn(Model):
    classId: Title
    date: date
    period: StrictInt = Field(ge=1, le=24)
    minutes: StrictInt = Field(default=5, ge=1, le=60)


@router.post("/checkins", status_code=201)
def open_checkin(data: CheckIn, user: Teacher, db: DB):
    features.require(db)
    check(db.one("SELECT id FROM classes WHERE id=%s FOR UPDATE", data.classId), 404, "Class not found.")
    closes = int(time.time()) + data.minutes * 60
    # Opening it again for the same period keeps everyone who has already checked in.
    db.run(
        """INSERT INTO checkins(id,class_id,date,period,secret,closes_at) VALUES(%s,%s,%s,%s,%s,%s)
        ON DUPLICATE KEY UPDATE secret=VALUES(secret),closes_at=VALUES(closes_at)""",
        uid(), data.classId, data.date, data.period, secrets.token_hex(32), closes,
    )
    return db.one("SELECT id FROM checkins WHERE class_id=%s AND date=%s AND period=%s", data.classId, data.date, data.period)


@router.get("/checkins/{key}")
def watch_checkin(key: str, user: Teacher, db: DB):
    """The code to show now and who has used one. The page asks again every few seconds."""
    features.require(db)
    row = db.one("SELECT secret,closes_at FROM checkins WHERE id=%s", key)
    check(row, 404)
    people = db.all("SELECT u.name,u.email FROM checkin_marks m JOIN users u ON u.id=m.user_id WHERE m.checkin_id=%s ORDER BY m.at,u.name", key)
    left = row["closes_at"] - int(time.time())
    return {"code": f"{key}.{checkin_code(row['secret'], int(time.time()) // STEP)}" if left > 0 else None, "secondsLeft": max(0, left), "people": people}


@router.post("/checkins/{key}/close", status_code=204)
def close_checkin(key: str, user: Teacher, db: DB):
    features.require(db)
    db.run("UPDATE checkins SET closes_at=0 WHERE id=%s", key)


class Present(Model):
    code: str = Field(pattern=r"^[0-9a-f-]{36}\.[0-9a-f]{12}$")


@router.post("/checkin")
def check_in(data: Present, user: Student, db: DB):
    """The teacher still saves the roll, so this fills it in and never overrules them."""
    features.require(db)
    auth_limit("check-in", user["id"], 30)
    key, _, code = data.code.partition(".")
    row = db.one("SELECT k.secret,k.closes_at,k.class_id,c.name FROM checkins k JOIN classes c ON c.id=k.class_id WHERE k.id=%s", key)
    now = int(time.time())
    step = now // STEP
    # A code works for 20 to 30 seconds: long enough to scan and load, too short to pass around.
    check(
        row and now < row["closes_at"] and any(hmac.compare_digest(checkin_code(row["secret"], step - n), code) for n in range(3)),
        409, "This code has expired. Scan the one on the screen now.",
    )
    check(db.one("SELECT 1 FROM class_members WHERE class_id=%s AND email=%s", row["class_id"], user["email"]), 403, "You are not in this class.")
    db.run("INSERT IGNORE INTO checkin_marks(checkin_id,user_id,at) VALUES(%s,%s,UTC_TIMESTAMP())", key, user["id"])
    return {"name": row["name"]}


# Quick polls

Choice = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class Poll(Model):
    classId: Title
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    choices: list[Choice] = Field(min_length=2, max_length=6)


@router.post("/polls", status_code=201)
def new_poll(data: Poll, user: Teacher, db: DB):
    group = managed_class(db, data.classId, user)
    check(len(set(data.choices)) == len(data.choices), 400, "Use different text for each choice.")
    db.run(
        "INSERT INTO polls(id,class_id,owner_id,question,choices,created_at) VALUES(%s,%s,%s,%s,%s,UTC_TIMESTAMP(6))",
        uid(), data.classId, user["id"], data.question, dumps(data.choices),
    )
    send(db, student_ids(db, data.classId), "notice", f"Quick poll for {group['name']}", data.question, "Classes")
    return {"ok": True}


@router.get("/polls")
def polls(user: User, db: DB):
    """A student sees how others voted only after voting, so the first answers don't lead the rest."""
    if not features.ready(db):
        return []
    student = user["role"] == "student"
    rows = db.all(
        f"""SELECT p.id,p.class_id classId,c.name className,p.question,p.choices,p.closed,p.created_at createdAt,
        (SELECT v.choice FROM poll_votes v WHERE v.poll_id=p.id AND v.user_id=%s) mine FROM polls p JOIN classes c ON c.id=p.class_id
        WHERE {"EXISTS(SELECT 1 FROM class_members m WHERE m.class_id=p.class_id AND m.email=%s)" if student else "p.owner_id=%s"}
        ORDER BY p.closed,p.created_at DESC LIMIT 50""",
        user["id"], user["email"] if student else user["id"],
    )
    votes = {}
    if rows:
        for row in db.all(f"SELECT poll_id,choice,COUNT(*) total FROM poll_votes WHERE poll_id IN ({','.join(['%s'] * len(rows))}) GROUP BY poll_id,choice", *[r["id"] for r in rows]):
            votes[row["poll_id"], row["choice"]] = row["total"]
    for row in rows:
        row.update(choices=parse(row["choices"]), closed=bool(row["closed"]), createdAt=row["createdAt"].isoformat() + "Z")
        shown = not student or row["closed"] or row["mine"] is not None
        row["votes"] = [votes.get((row["id"], n), 0) for n in range(len(row["choices"]))] if shown else None
    return rows


class Vote(Model):
    choice: StrictInt = Field(ge=0, le=5)


@router.post("/polls/{key}/vote", status_code=204)
def vote(key: str, data: Vote, user: Student, db: DB):
    features.require(db)
    row = db.one(
        "SELECT p.choices,p.closed FROM polls p JOIN class_members m ON m.class_id=p.class_id AND m.email=%s WHERE p.id=%s FOR UPDATE", user["email"], key
    )
    check(row, 404, "Poll not found.")
    check(not row["closed"], 409, "This poll has closed.")
    check(data.choice < len(parse(row["choices"])), 400, "Choose one of the answers.")
    db.run("INSERT INTO poll_votes(poll_id,user_id,choice) VALUES(%s,%s,%s) ON DUPLICATE KEY UPDATE choice=VALUES(choice)", key, user["id"], data.choice)


@router.post("/polls/{key}/close", status_code=204)
def close_poll(key: str, user: Teacher, db: DB):
    features.require(db)
    check(db.run("UPDATE polls SET closed=TRUE WHERE id=%s AND owner_id=%s AND NOT closed", key, user["id"]).rowcount, 404, "Poll not found.")


@router.delete("/polls/{key}", status_code=204)
def delete_poll(key: str, user: Teacher, db: DB):
    features.require(db)
    check(db.run("DELETE FROM polls WHERE id=%s AND owner_id=%s", key, user["id"]).rowcount, 404, "Poll not found.")


# Project groups

class ProjectGroup(Model):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    emails: list[Email] = Field(min_length=1, max_length=30)


class ProjectGroups(Model):
    groups: list[ProjectGroup] = Field(max_length=100)


@router.get("/tasks/{key}/groups")
def groups(key: str, user: User, db: DB):
    """Every group for a teacher, and only their own for a student."""
    features.require(db)
    rows = db.all("SELECT name,email FROM project_groups WHERE task_id=%s ORDER BY name,email", key)
    if user["role"] == "student":
        mine = {row["name"] for row in rows if row["email"].lower() == user["email"]}
        rows = [row for row in rows if row["name"] in mine]
    names, found = names_by_email(db, {row["email"] for row in rows}), {}
    for row in rows:
        found.setdefault(row["name"], []).append({"email": row["email"], "name": names.get(row["email"].lower())})
    return [{"name": name, "members": members} for name, members in found.items()]


@router.put("/tasks/{key}/groups", status_code=204)
def set_groups(key: str, data: ProjectGroups, user: Teacher, db: DB):
    """One hand-in and one mark then count for the whole group."""
    features.require(db)
    row = db.one("SELECT title FROM tasks WHERE id=%s FOR UPDATE", key)
    check(row, 404, "Assignment not found.")
    check_owner(db, user, key)
    members = [email for group in data.groups for email in group.emails]
    check(len(members) == len(set(members)), 400, "Put each student in one group.")
    check(len({group.name.casefold() for group in data.groups}) == len(data.groups), 400, "Give each group its own name.")
    before = {r["email"]: r["name"] for r in db.all("SELECT email,name FROM project_groups WHERE task_id=%s", key)}
    db.run("DELETE FROM project_groups WHERE task_id=%s", key)
    if members:
        db.conn.exec_driver_sql("INSERT INTO project_groups(task_id,email,name) VALUES(%s,%s,%s)", [(key, email, g.name) for g in data.groups for email in g.emails])
    for group in data.groups:
        moved = [email for email in group.emails if before.get(email) != group.name]
        send(db, ids_by_email(db, moved).values(), "assignment", f"You are in {group.name}: {row['title']}", "One person hands in for the whole group.", "Assignments")


# Comments on handed-in files

class Comment(Model):
    page: StrictInt = Field(ge=1, le=2000)
    # Where on the page, as a share of its width and height.
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


def handed_in(db, key, user, change=False):
    row = db.one("SELECT id,task_id,student_email,filename FROM task_submissions WHERE id=%s", key)
    check(row, 404, "Submission not found.")
    if user["role"] == "teacher":
        if change:
            check_owner(db, user, row["task_id"])
    else:
        check(user["email"] in group_of(db, row["task_id"], row["student_email"]), 404, "Submission not found.")
    return row


def group_of(db, task_id, email):
    """Everyone a hand-in counts for, the person who sent it included."""
    email = email.lower()
    if not features.ready(db):
        return {email}
    return {email} | {row["email"].lower() for row in db.all(
        "SELECT b.email FROM project_groups a JOIN project_groups b ON b.task_id=a.task_id AND b.name=a.name WHERE a.task_id=%s AND a.email=%s", task_id, email
    )}


@router.get("/task-submissions/{key}/comments")
def comments(key: str, user: User, db: DB):
    features.require(db)
    handed_in(db, key, user)
    return db.all(
        "SELECT c.id,c.page,c.x,c.y,c.body,u.name author,c.author_id=%s mine FROM file_comments c JOIN users u ON u.id=c.author_id WHERE c.submission_id=%s ORDER BY c.page,c.y,c.id",
        user["id"], key,
    )


@router.post("/task-submissions/{key}/comments", status_code=201)
def comment(key: str, data: Comment, user: Teacher, db: DB):
    features.require(db)
    handed_in(db, key, user, change=True)
    total = db.one("SELECT COUNT(*) total FROM file_comments WHERE submission_id=%s", key)["total"]
    check(total < 200, 409, "A file can have up to 200 comments.")
    comment_id = uid()
    db.run(
        "INSERT INTO file_comments(id,submission_id,author_id,page,x,y,body,created_at) VALUES(%s,%s,%s,%s,%s,%s,%s,UTC_TIMESTAMP(6))",
        comment_id, key, user["id"], data.page, data.x, data.y, data.body,
    )
    return {"id": comment_id}


@router.delete("/file-comments/{key}", status_code=204)
def delete_comment(key: str, user: Teacher, db: DB):
    features.require(db)
    check(db.run("DELETE FROM file_comments WHERE id=%s AND author_id=%s", key, user["id"]).rowcount, 404, "Comment not found.")
