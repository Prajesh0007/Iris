"""Shared classes, join codes, timetables, leave and questions about classwork."""
import secrets
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter
from fastapi.responses import Response
from pydantic import Field, StrictInt, StringConstraints, model_validator

import features
from auth import Email, Student, Teacher, User, auth_limit
from campus import Short, check_owner, locked_ids, own, visible
from db import DB, Model, Title, check, uid
from files import decode, image_type
from notifications import ids_by_email, send, send_grouped

router = APIRouter()
# Without the letters and digits people mix up when they copy a code from a board.
LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def team(db, class_id):
    """Everyone who teaches a class. Empty when nobody is recorded, so it is open to every teacher."""
    return {row["id"] for row in db.all(
        """SELECT u.id FROM class_teachers t JOIN users u ON u.id=t.user_id WHERE t.class_id=%s AND u.role='teacher' AND NOT u.suspended""", class_id
    )} | {row["id"] for row in db.all(
        "SELECT u.id FROM record_owners o JOIN users u ON u.id=o.owner_id WHERE o.record_id=%s AND u.role='teacher' AND NOT u.suspended", class_id
    )}


def managed_class(db, key, user):
    features.require(db)
    row = db.one("SELECT id,name FROM classes WHERE id=%s FOR UPDATE", key)
    check(row, 404, "Class not found.")
    check_owner(db, user, key)
    return row


# Join codes

@router.post("/classes/{key}/code")
def new_code(key: str, user: Teacher, db: DB):
    """Create a join code, or replace it so the old one stops working."""
    managed_class(db, key, user)
    code = "".join(secrets.choice(LETTERS) for _ in range(8))
    db.run("REPLACE INTO class_codes(class_id,code) VALUES(%s,%s)", key, code)
    return {"code": code}


@router.delete("/classes/{key}/code", status_code=204)
def remove_code(key: str, user: Teacher, db: DB):
    managed_class(db, key, user)
    db.run("DELETE FROM class_codes WHERE class_id=%s", key)


class Join(Model):
    code: Annotated[str, StringConstraints(max_length=20)]


@router.post("/classes/join")
def join(data: Join, user: Student, db: DB):
    features.require(db)
    auth_limit("join-class", user["id"], 10)
    code = "".join(letter for letter in data.code.upper() if letter.isalnum())
    group = db.one("SELECT c.id,c.name FROM class_codes k JOIN classes c ON c.id=k.class_id WHERE k.code=%s FOR UPDATE", code)
    check(group, 404, "No class uses that code. Check it with your teacher.")
    size = db.one("SELECT COUNT(*) total FROM class_members WHERE class_id=%s", group["id"])["total"]
    check(size < 500, 409, "This class is full.")
    added = db.run("INSERT IGNORE INTO class_members(class_id,email) VALUES(%s,%s)", group["id"], user["email"]).rowcount
    check(added, 409, f"You are already in {group['name']}.")
    for teacher in team(db, group["id"]):
        send_grouped(db, teacher, "joined:" + group["id"][:60], "account",
                     lambda n: f"{n} student{'s' if n > 1 else ''} joined {group['name']}", "Classes")
    return {"name": group["name"]}


class Copy(Model):
    name: Title
    term: Short(80) = ""
    startsOn: date | None = None
    endsOn: date | None = None
    withStudents: bool = False

    @model_validator(mode="after")
    def validate_term(self):
        if self.startsOn and self.endsOn and self.endsOn < self.startsOn:
            raise ValueError("The semester must end after it starts.")
        return self


@router.post("/classes/{key}/copy", status_code=201)
def copy_class(key: str, data: Copy, user: Teacher, db: DB):
    """The same class for a new semester: its details, timetable, grade weights and team. No marks, attendance or work."""
    managed_class(db, key, user)
    new = uid()
    db.run("INSERT INTO classes(id,name,students) VALUES(%s,%s,NULL)", new, data.name)
    db.run("INSERT INTO class_details(class_id,subject,section,room,term,starts_on,ends_on,description,minimum) VALUES(%s,'','','',%s,%s,%s,'',75)", new, data.term, data.startsOn, data.endsOn)
    db.run("""UPDATE class_details n JOIN class_details o ON o.class_id=%s
        SET n.subject=o.subject,n.section=o.section,n.room=o.room,n.description=o.description,n.minimum=o.minimum WHERE n.class_id=%s""", key, new)
    db.run("INSERT INTO timetable_slots(class_id,weekday,period,starts,ends,room) SELECT %s,weekday,period,starts,ends,room FROM timetable_slots WHERE class_id=%s", new, key)
    db.run("INSERT INTO grade_weights(class_id,exams,assignments,attendance,missing_zero) SELECT %s,exams,assignments,attendance,missing_zero FROM grade_weights WHERE class_id=%s", new, key)
    # The person who copies it owns it, and stays on the team.
    db.run("INSERT INTO class_teachers(class_id,user_id) SELECT %s,user_id FROM class_teachers WHERE class_id=%s", new, key)
    if data.withStudents:
        db.run("INSERT INTO class_members(class_id,email) SELECT %s,email FROM class_members WHERE class_id=%s", new, key)
    own(db, user, new)
    return {"id": new}


# Co-teachers

class Team(Model):
    emails: list[Email] = Field(max_length=10)


@router.put("/classes/{key}/teachers", status_code=204)
def share(key: str, data: Team, user: Teacher, db: DB):
    """Choose who else teaches this class. They can edit it, its work and its papers."""
    group = managed_class(db, key, user)
    owner = db.one("SELECT owner_id FROM record_owners WHERE record_id=%s", key)
    if not owner:
        own(db, user, key)
    check(not owner or owner["owner_id"] == user["id"], 403, "Only the teacher who created this class can choose who shares it.")
    emails = [email for email in dict.fromkeys(data.emails) if email != user["email"]]
    found = ids_by_email(db, emails, "role='teacher' AND approved AND NOT suspended")
    missing = [email for email in emails if email not in found]
    check(not missing, 400, "No approved teacher has this address: " + ", ".join(missing[:3]))
    before = {row["user_id"] for row in db.all("SELECT user_id FROM class_teachers WHERE class_id=%s", key)}
    db.run("DELETE FROM class_teachers WHERE class_id=%s", key)
    if found:
        db.conn.exec_driver_sql(
            "INSERT INTO class_teachers(class_id,user_id) VALUES(%s,%s)", [(key, teacher) for teacher in (user["id"], *found.values())]
        )
    send(db, set(found.values()) - before, "account", f"{user['name']} shared a class with you: {group['name']}",
         "You can edit it, its assignments and its exams.", "Classes")


# Timetable

Clock = Annotated[str, StringConstraints(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]


class Slot(Model):
    weekday: StrictInt = Field(ge=0, le=6)
    period: StrictInt = Field(ge=1, le=24)
    starts: Clock
    ends: Clock
    room: Short(80) = ""


class Timetable(Model):
    slots: list[Slot] = Field(max_length=80)

    @model_validator(mode="after")
    def validate_slots(self):
        if any(slot.ends <= slot.starts for slot in self.slots):
            raise ValueError("Each period must end after it starts.")
        if len({(slot.weekday, slot.period) for slot in self.slots}) < len(self.slots):
            raise ValueError("The same period is listed twice on one day.")
        return self


@router.put("/classes/{key}/timetable", status_code=204)
def set_timetable(key: str, data: Timetable, user: Teacher, db: DB):
    managed_class(db, key, user)
    db.run("DELETE FROM timetable_slots WHERE class_id=%s", key)
    if data.slots:
        db.conn.exec_driver_sql(
            "INSERT INTO timetable_slots(class_id,weekday,period,starts,ends,room) VALUES(%s,%s,%s,%s,%s,%s)",
            [(key, slot.weekday, slot.period, slot.starts, slot.ends, slot.room) for slot in data.slots],
        )


@router.get("/timetable")
def timetable(user: User, db: DB):
    features.require(db)
    rows = db.all(
        """SELECT t.class_id classId,c.name,COALESCE(d.subject,'') subject,t.weekday,t.period,t.starts,t.ends,
        IF(t.room='',COALESCE(d.room,''),t.room) room FROM timetable_slots t JOIN classes c ON c.id=t.class_id
        LEFT JOIN class_details d ON d.class_id=t.class_id ORDER BY t.weekday,t.starts,c.name"""
    )
    if user["role"] == "student":
        mine = {row["class_id"] for row in db.all("SELECT class_id FROM class_members WHERE email=%s", user["email"])}
        return [row for row in rows if row["classId"] in mine]
    locked = locked_ids(db, user)
    return [{**row, "mine": row["classId"] not in locked} for row in rows]


# Leave

def on_leave(db, emails, day):
    """Which of these students have approved leave on a day."""
    emails = list(emails)
    if not emails or not features.ready(db):
        return set()
    marks = ",".join(["%s"] * len(emails))
    return {row["email"].lower() for row in db.all(
        f"""SELECT u.email FROM leave_requests l JOIN users u ON u.id=l.student_id
        WHERE l.state='approved' AND %s BETWEEN l.starts_on AND l.ends_on AND u.email IN ({marks})""", day, *emails,
    )}


class Leave(Model):
    startsOn: date
    endsOn: date
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)]
    image: str | None = Field(default=None, max_length=1_000_000)


def student_teachers(db, email):
    """The teachers who can decide a student's leave: those of any class the student is in."""
    found = set()
    for row in db.all("SELECT class_id FROM class_members WHERE email=%s", email):
        found |= team(db, row["class_id"])
    return found


@router.post("/leave", status_code=201)
def ask_leave(data: Leave, user: Student, db: DB):
    features.require(db)
    today = datetime.now(UTC).date()
    check(data.startsOn <= data.endsOn, 400, "Leave must end on or after the day it starts.")
    check((data.endsOn - data.startsOn).days < 60, 400, "Ask for up to 60 days at a time.")
    check(data.startsOn >= today - timedelta(days=30), 400, "Leave can start up to 30 days ago.")
    check(data.endsOn <= today + timedelta(days=365), 400, "Choose dates within the next year.")
    check(db.one("SELECT 1 FROM class_members WHERE email=%s LIMIT 1", user["email"]), 409, "Join a class first, so a teacher can answer.")
    picture = decode(data.image) if data.image else None
    check(not picture or image_type(picture), 400, "Choose a picture of the letter.")
    db.one("SELECT id FROM users WHERE id=%s FOR UPDATE", user["id"])
    waiting = db.one("SELECT COUNT(*) total FROM leave_requests WHERE student_id=%s AND state='pending'", user["id"])["total"]
    check(waiting < 5, 409, "You already have 5 requests waiting for an answer.")
    db.run(
        """INSERT INTO leave_requests(id,student_id,starts_on,ends_on,reason,image,created_at)
        VALUES(%s,%s,%s,%s,%s,%s,UTC_TIMESTAMP(6))""",
        uid(), user["id"], data.startsOn, data.endsOn, data.reason, picture,
    )
    for teacher in student_teachers(db, user["email"]):
        send_grouped(db, teacher, "leave", "attendance", lambda n: f"{n} leave request{'s' if n > 1 else ''} to answer", "Attendance")
    return {"ok": True}


def may_answer(db, user):
    """Emails of the students in classes this teacher can manage."""
    locked = locked_ids(db, user)
    return {row["email"].lower() for row in db.all("SELECT class_id,email FROM class_members") if row["class_id"] not in locked}


@router.get("/leave")
def leave(user: User, db: DB):
    features.require(db)
    student = user["role"] == "student"
    rows = db.all(
        f"""SELECT l.id,u.name,u.email,l.starts_on startsOn,l.ends_on endsOn,l.reason,l.image IS NOT NULL hasImage,l.state,
        l.decided_by decidedBy,l.note,l.created_at createdAt FROM leave_requests l JOIN users u ON u.id=l.student_id
        {"WHERE l.student_id=%s" if student else ""} ORDER BY l.state='pending' DESC,l.created_at DESC LIMIT 500""",
        *([user["id"]] if student else []),
    )
    if not student:
        mine = may_answer(db, user)
        rows = [row for row in rows if row["email"].lower() in mine]
    return [{**row, "hasImage": bool(row["hasImage"]), "createdAt": row["createdAt"].isoformat() + "Z"} for row in rows]


def one_leave(db, key, user):
    features.require(db)
    row = db.one(
        "SELECT l.*,u.email FROM leave_requests l JOIN users u ON u.id=l.student_id WHERE l.id=%s FOR UPDATE", key
    )
    check(row and (row["student_id"] == user["id"] or (user["role"] == "teacher" and row["email"].lower() in may_answer(db, user))), 404, "Request not found.")
    return row


@router.get("/leave/{key}/image")
def leave_image(key: str, user: User, db: DB):
    row = one_leave(db, key, user)
    check(row["image"], 404)
    return Response(row["image"], media_type=image_type(row["image"]))


class Decision(Model):
    approve: bool
    note: Short(500) = ""


@router.post("/leave/{key}/decision", status_code=204)
def decide(key: str, data: Decision, user: Teacher, db: DB):
    row = one_leave(db, key, user)
    check(row["state"] == "pending", 409, f"{row['decided_by']} has already answered this request.")
    db.run("UPDATE leave_requests SET state=%s,decided_by=%s,note=%s WHERE id=%s", "approved" if data.approve else "declined", user["name"], data.note, key)
    if data.approve:
        # Rolls already taken for those days change too.
        db.run(
            "UPDATE attendance SET status='Excused' WHERE student_email=%s AND status='Absent' AND date BETWEEN %s AND %s",
            row["email"], row["starts_on"].isoformat(), row["ends_on"].isoformat(),
        )
    days = f"{row['starts_on']:%d %b} to {row['ends_on']:%d %b %Y}"
    send(db, [row["student_id"]], "attendance", f"Leave {'approved' if data.approve else 'not approved'}: {days}", data.note, "Attendance")


@router.delete("/leave/{key}", status_code=204)
def cancel_leave(key: str, user: Student, db: DB):
    check(one_leave(db, key, user)["state"] == "pending", 409, "This request has already been answered.")
    db.run("DELETE FROM leave_requests WHERE id=%s", key)


# Questions about classwork

Topic = Literal["task", "note", "class"]
PLACES = {"task": ("tasks", "Assignments"), "note": ("notes", "Library"), "class": ("classes", "Classes")}


def subject(db, topic, key, user):
    """The record a thread belongs to, if this person can see it."""
    features.require(db)
    table = PLACES[topic][0]
    rows = db.all(f"SELECT id,{'name title' if topic == 'class' else 'title'} FROM {table} WHERE id=%s", key)
    if topic != "class":
        rows = visible(db, user, rows, table)
    elif user["role"] == "student":
        rows = [row for row in rows if db.one("SELECT 1 FROM class_members WHERE class_id=%s AND email=%s", key, user["email"])]
    check(rows, 404)
    return rows[0]


@router.get("/discussion/{topic}/{key}")
def thread(topic: Topic, key: str, user: User, db: DB):
    subject(db, topic, key, user)
    teacher = user["role"] == "teacher"
    moderates = teacher and not locked_ids(db, user, key)
    return [
        {"id": row["id"], "body": row["body"], "at": row["created_at"].isoformat() + "Z", "name": row["name"],
         "teacher": row["role"] == "teacher", "mine": row["author_id"] == user["id"],
         # Classmates see names. Only teachers see addresses.
         "email": row["email"] if teacher else None, "removable": moderates or row["author_id"] == user["id"]}
        for row in db.all(
            """SELECT p.id,p.body,p.created_at,p.author_id,u.name,u.email,u.role FROM discussion_posts p JOIN users u ON u.id=p.author_id
            WHERE p.topic=%s AND p.record_id=%s ORDER BY p.created_at,p.id LIMIT 500""", topic, key,
        )
    ]


class Post(Model):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


@router.post("/discussion/{topic}/{key}", status_code=201)
def post(topic: Topic, key: str, data: Post, user: User, db: DB):
    record = subject(db, topic, key, user)
    auth_limit("discussion", user["id"], 30, 600)
    db.run(
        "INSERT INTO discussion_posts(id,topic,record_id,author_id,body,created_at) VALUES(%s,%s,%s,%s,%s,UTC_TIMESTAMP(6))",
        uid(), topic, key, user["id"], data.body,
    )
    people = {row["author_id"] for row in db.all("SELECT DISTINCT author_id FROM discussion_posts WHERE topic=%s AND record_id=%s", topic, key)}
    # For an assignment or a resource this is its owner, for a class its whole team.
    for person in (people | team(db, key)) - {user["id"]}:
        send_grouped(db, person, f"discussion:{key}"[:80], "discussion",
                     lambda n: f"{n} new message{'s' if n > 1 else ''}: {record['title']}", PLACES[topic][1])
    return {"ok": True}


@router.delete("/discussion/{key}", status_code=204)
def remove_post(key: str, user: User, db: DB):
    features.require(db)
    row = db.one("SELECT record_id,author_id FROM discussion_posts WHERE id=%s FOR UPDATE", key)
    check(row, 404)
    check(row["author_id"] == user["id"] or (user["role"] == "teacher" and not locked_ids(db, user, row["record_id"])), 403,
          "Only the writer or the teacher can remove this.")
    db.run("DELETE FROM discussion_posts WHERE id=%s", key)
