from datetime import UTC, date, datetime, timedelta
from json import dumps
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter
from fastapi.responses import Response, StreamingResponse
from pydantic import AwareDatetime, Field, StrictInt, StringConstraints, model_validator

import features
from auth import Email, Student, Teacher, User
from exports import csv_response
from files import decode, image_type
from normalization import AUDIENCE_TABLES, audience_by_record, replace_class_targets
from notifications import ids_by_email, send, student_ids
from db import DB, Description, Model, Title, check, env, iso, uid

router = APIRouter()


def Short(size):
    return Annotated[str, StringConstraints(strip_whitespace=True, max_length=size)]


def own(db, user, key):
    if features.ready(db):
        db.run("INSERT INTO record_owners(record_id,owner_id) VALUES(%s,%s)", key, user["id"])


def locked_ids(db, user, key=None):
    """Classroom records that belong to another active teacher. Anything without an owner,
    and anything whose teacher was suspended or changed role, stays open to every teacher.
    So does a shared class, with its work, for the colleagues who share it."""
    if user["role"] != "teacher" or not features.ready(db):
        return set()
    owners = {row["id"]: row["owner_id"] for row in db.all(
        """SELECT o.record_id id,o.owner_id FROM record_owners o JOIN users u ON u.id=o.owner_id
        WHERE u.id<>%s AND u.role='teacher' AND u.suspended=0""" + (" AND o.record_id=%s" if key else ""),
        user["id"], *([key] if key else []),
    )}
    teams = {}
    for row in db.all(
        """SELECT t.class_id,t.user_id FROM class_teachers t
        JOIN class_teachers mine ON mine.class_id=t.class_id AND mine.user_id=%s""", user["id"],
    ) if owners else []:
        teams.setdefault(row["class_id"], set()).add(row["user_id"])
    locked = owners.keys() - teams.keys()
    if teams:
        places = ",".join(["%s"] * len(teams))
        for table in ("tasks", "notes", "notices"):
            for row in db.all(f"SELECT record_id,class_id FROM {table}_class_targets WHERE class_id IN ({places})", *teams):
                # Work that a teacher outside the team set for the class stays theirs.
                if owners.get(row["record_id"]) in teams[row["class_id"]]:
                    locked.discard(row["record_id"])
    return locked


def with_questions(db, topic, rows):
    """How many messages each record has, so nobody opens an empty thread to find out."""
    totals = {row["record_id"]: row["total"] for row in db.all(
        "SELECT record_id,COUNT(*) total FROM discussion_posts WHERE topic=%s GROUP BY record_id", topic
    )} if features.ready(db) else {}
    for row in rows:
        row["messages"] = totals.get(row["id"], 0)
    return rows


def forget(db, key):
    """What was kept beside a record that has just been deleted."""
    if features.ready(db):
        db.run("DELETE FROM record_owners WHERE record_id=%s", key)
        db.run("DELETE FROM discussion_posts WHERE record_id=%s", key)


def check_owner(db, user, key):
    check(not locked_ids(db, user, key), 403, "Only the teacher who created this can change it.")


def with_locks(db, user, rows):
    if user["role"] == "teacher":
        locked = locked_ids(db, user)
        for row in rows:
            row["locked"] = row["id"] in locked
    return rows


class Group(Model):
    name: Title
    students: list[Email] = Field(min_length=1, max_length=500)
    subject: Short(120) = ""
    section: Short(40) = ""
    room: Short(80) = ""
    term: Short(80) = ""
    startsOn: date | None = None
    endsOn: date | None = None
    description: Short(2000) = ""
    minimum: StrictInt = Field(default=75, ge=0, le=100)

    @model_validator(mode="after")
    def validate_term(self):
        if self.startsOn and self.endsOn and self.endsOn < self.startsOn:
            raise ValueError("The semester must end after it starts.")
        return self


NO_DETAILS = {"subject": "", "section": "", "room": "", "term": "", "startsOn": None, "endsOn": None, "description": "", "minimum": 75}


def with_details(db, groups):
    details = {
        row.pop("class_id"): row
        for row in db.all(
            "SELECT class_id,subject,section,room,term,starts_on startsOn,ends_on endsOn,description,minimum FROM class_details"
        )
    } if features.ready(db) else {}
    return [{**group, **details.get(group["id"], NO_DETAILS)} for group in groups]


def save_details(db, key, data):
    if not features.ready(db):
        return
    db.run(
        """INSERT INTO class_details(class_id,subject,section,room,term,starts_on,ends_on,description,minimum)
        VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE subject=VALUES(subject),section=VALUES(section),
          room=VALUES(room),term=VALUES(term),starts_on=VALUES(starts_on),ends_on=VALUES(ends_on),
          description=VALUES(description),minimum=VALUES(minimum)""",
        key, data.subject, data.section, data.room, data.term, data.startsOn, data.endsOn, data.description, data.minimum,
    )


def names_by_email(db, emails):
    """Names of registered members. Invited students may not have accounts yet."""
    found, emails = {}, sorted(emails)
    for start in range(0, len(emails), 500):
        chunk = emails[start:start + 500]
        marks = ",".join(["%s"] * len(chunk))
        for row in db.all(f"SELECT name,email FROM users WHERE email IN ({marks})", *chunk):
            found[row["email"].lower()] = row["name"]
    return found


@router.get("/classes")
def classes(user: User, db: DB):
    if user["role"] == "student":
        return with_questions(db, "class", with_details(db, db.all(
            """SELECT c.id,c.name,(SELECT COUNT(*) FROM class_members o WHERE o.class_id=c.id) size
            FROM class_members m JOIN classes c ON c.id=m.class_id WHERE m.email=%s ORDER BY c.name""",
            user["email"],
        )))
    records = db.all("SELECT id,name FROM classes ORDER BY name")
    members = db.all("SELECT class_id,email FROM class_members ORDER BY email")
    names = names_by_email(db, {member["email"] for member in members})
    memberships = {}
    for member in members:
        memberships.setdefault(member["class_id"], []).append(
            {"email": member["email"], "name": names.get(member["email"].lower())}
        )
    rows = with_questions(db, "class", with_locks(db, user, with_details(db, [dict(c, students=memberships.get(c["id"], [])) for c in records])))
    if features.ready(db):
        codes = {row["class_id"]: row["code"] for row in db.all("SELECT class_id,code FROM class_codes")}
        owners = {row["record_id"]: row["owner_id"] for row in db.all("SELECT record_id,owner_id FROM record_owners")}
        teams = {}
        for row in db.all("SELECT t.class_id,u.id,u.name,u.email FROM class_teachers t JOIN users u ON u.id=t.user_id ORDER BY u.name"):
            teams.setdefault(row["class_id"], []).append(row)
        for row in rows:
            row["code"] = None if row["locked"] else codes.get(row["id"])
            row["mine"] = owners.get(row["id"]) in (None, user["id"])
            row["teachers"] = [{"name": t["name"], "email": t["email"]} for t in teams.get(row["id"], []) if t["id"] != owners.get(row["id"])]
    return rows


@router.post("/classes", status_code=201)
def create_group(data: Group, user: Teacher, db: DB):
    key = uid()
    emails = list(dict.fromkeys(data.students))
    db.run(
        "INSERT INTO classes(id,name,students) VALUES(%s,%s,NULL)", key, data.name,
    )
    db.conn.exec_driver_sql(
        "INSERT INTO class_members(class_id,email) VALUES (%s,%s)",
        [(key, email) for email in emails],
    )
    save_details(db, key, data)
    own(db, user, key)
    return {"ok": True, "id": key}


@router.put("/classes/{key}")
def edit_group(key: str, data: Group, user: Teacher, db: DB):
    """Rename a class or change its members. Recorded attendance is kept."""
    check(db.one("SELECT id FROM classes WHERE id=%s FOR UPDATE", key), 404, "Class not found.")
    check_owner(db, user, key)
    wanted = set(data.students)
    current = {row["email"] for row in db.all("SELECT email FROM class_members WHERE class_id=%s", key)}
    db.run("UPDATE classes SET name=%s WHERE id=%s", data.name, key)
    removed, added = sorted(current - wanted), sorted(wanted - current)
    if removed:
        marks = ",".join(["%s"] * len(removed))
        db.run(f"DELETE FROM class_members WHERE class_id=%s AND email IN ({marks})", key, *removed)
    if added:
        db.conn.exec_driver_sql(
            "INSERT INTO class_members(class_id,email) VALUES (%s,%s)", [(key, email) for email in added]
        )
    save_details(db, key, data)
    return {"added": len(added), "removed": len(removed)}


@router.delete("/classes/{key}", status_code=204)
def delete_group(key: str, user: Teacher, db: DB):
    """Remove a class made by mistake. Once anything refers to it, it is kept."""
    check(db.one("SELECT id FROM classes WHERE id=%s FOR UPDATE", key), 404, "Class not found.")
    check_owner(db, user, key)
    for table in ("attendance", "grades", *(name + "_class_targets" for name in AUDIENCE_TABLES)):
        check(
            not db.one(f"SELECT 1 FROM {table} WHERE class_id=%s LIMIT 1", key),
            409,
            "This class already has attendance or shared work, so it is kept.",
        )
    db.run("DELETE FROM class_members WHERE class_id=%s", key)
    db.run("DELETE FROM classes WHERE id=%s", key)
    forget(db, key)


@router.get("/attendance")
def attendance(user: User, db: DB, classId: str = "", email: str = ""):
    """A student's own record. A teacher can ask for one student in one class."""
    topics = features.ready(db)
    where, params = "1=1", ()
    if user["role"] == "student":
        where, params = "a.student_email=%s", (user["email"],)
    elif classId and email:
        where, params = "a.class_id=%s AND a.student_email=%s", (classId, email)
    return db.all(
        f"""SELECT a.id,a.class_id classId,c.name,student_email email,a.date,a.period,status,{"t.topic" if topics else "NULL topic"}
        FROM attendance a JOIN classes c ON c.id=a.class_id
        {"LEFT JOIN attendance_topics t ON t.class_id=a.class_id AND t.date=a.date AND t.period=a.period" if topics else ""}
        WHERE {where} ORDER BY a.date DESC,a.period DESC,student_email LIMIT 10000""",
        *params,
    )


@router.get("/attendance/days")
def attendance_days(user: Teacher, db: DB, classId: str):
    """How each day went for a whole class, for the attendance calendar."""
    sums = ",".join(f"SUM(status='{status}') {status.lower()}" for status in STATUSES)
    rows = db.all(f"SELECT date,{sums} FROM attendance WHERE class_id=%s GROUP BY date ORDER BY date", classId)
    return [{key: value if key == "date" else int(value) for key, value in row.items()} for row in rows]


@router.get("/attendance/day")
def attendance_day(user: Teacher, db: DB, classId: str, date: date):
    rows = db.all(
        "SELECT student_email email,period,status FROM attendance WHERE class_id=%s AND date=%s ORDER BY student_email,period",
        classId, date,
    )
    names = names_by_email(db, {row["email"] for row in rows})
    topics = db.all(
        "SELECT period,topic FROM attendance_topics WHERE class_id=%s AND date=%s", classId, date
    ) if features.ready(db) else []
    return {
        "marks": [{**row, "name": names.get(row["email"].lower())} for row in rows],
        "topics": {row["period"]: row["topic"] for row in topics},
    }


STATUSES = ("Present", "Late", "Absent", "Excused")


def attendance_totals(db, condition, *params):
    sums = ",".join(f"SUM(a.status='{status}') {status.lower()}" for status in STATUSES)
    rows = db.all(
        f"""SELECT a.class_id classId,c.name className,a.student_email email,{sums},COUNT(*) total
        FROM attendance a JOIN classes c ON c.id=a.class_id WHERE {condition}
        GROUP BY a.class_id,c.name,a.student_email ORDER BY c.name,a.student_email""",
        *params,
    )
    for row in rows:
        for field in ("present", "late", "absent", "excused", "total"):
            row[field] = int(row[field])
        # Excused sessions do not count for or against a student.
        counted = row["total"] - row["excused"]
        row["rate"] = round((row["present"] + row["late"]) * 100 / counted, 1) if counted else None
    return rows


@router.get("/attendance/summary")
def attendance_summary(user: User, db: DB, classId: str = ""):
    if user["role"] == "student":
        return attendance_totals(db, "a.student_email=%s", user["email"])
    rows = attendance_totals(db, "a.class_id=%s", classId) if classId else attendance_totals(db, "1=1")
    names = names_by_email(db, {row["email"] for row in rows})
    for row in rows:
        row["name"] = names.get(row["email"].lower())
    return rows


@router.get("/attendance/roll")
def existing_roll(user: Teacher, db: DB, classId: str, date: date, period: int):
    """The saved roll for one session, so editing never starts from a blank list."""
    rows = db.all(
        "SELECT student_email email,status FROM attendance WHERE class_id=%s AND date=%s AND period=%s",
        classId, date, period,
    )
    topic = features.ready(db) and db.one(
        "SELECT topic FROM attendance_topics WHERE class_id=%s AND date=%s AND period=%s", classId, date, period
    )
    # Imported here because classroom depends on this module.
    from classroom import on_leave

    members = [row["email"] for row in db.all("SELECT email FROM class_members WHERE class_id=%s", classId)]
    present = [row["email"].lower() for row in db.all(
        """SELECT u.email FROM checkin_marks m JOIN checkins k ON k.id=m.checkin_id JOIN users u ON u.id=m.user_id
        WHERE k.class_id=%s AND k.date=%s AND k.period=%s""", classId, date, period,
    )] if features.ready(db) else []
    return {"checkedIn": present, "recorded": bool(rows), "statuses": {row["email"]: row["status"] for row in rows}, "topic": topic["topic"] if topic else "",
            "leave": sorted(on_leave(db, members, date))}


@router.get("/attendance/export")
def export_attendance(user: Teacher, db: DB, classId: str):
    group = db.one("SELECT name FROM classes WHERE id=%s", classId)
    check(group, 404, "Class not found.")
    rows = attendance_summary(user, db, classId)
    return csv_response(
        group["name"] + " attendance.csv",
        ["Name", "Email", "Present", "Late", "Absent", "Excused", "Sessions", "Attendance %"],
        [[r["name"], r["email"], r["present"], r["late"], r["absent"], r["excused"], r["total"], r["rate"]] for r in rows],
    )


class Roll(Model):
    classId: Title
    date: date
    period: StrictInt = Field(ge=1, le=24)
    present: list[Email]
    late: list[Email] = []
    excused: list[Email] = []
    topic: Short(200) = ""


@router.post("/attendance", status_code=201)
def record(data: Roll, user: Teacher, db: DB):
    # Tomorrow in UTC is already today in some time zones.
    check(data.date <= datetime.now(UTC).date() + timedelta(days=1), 400, "Attendance can't be taken for a future day.")
    group = db.one("SELECT id,name FROM classes WHERE id=%s FOR UPDATE", data.classId)
    check(group, 404)
    members = {
        row["email"]
        for row in db.all(
            "SELECT email FROM class_members WHERE class_id=%s", data.classId
        )
    }
    marks = {}
    for status, emails in (("Present", data.present), ("Late", data.late), ("Excused", data.excused)):
        for email in set(emails):
            check(email in members and email not in marks, 400, "Give each class member one status.")
            marks[email] = status
    from classroom import on_leave

    # Approved leave covers an absence, whatever was ticked on the roll.
    for email in members - marks.keys():
        marks[email] = "Absent"
    for email in on_leave(db, [e for e in members if marks[e] == "Absent"], data.date):
        marks[email] = "Excused"
    previous = {
        row["email"]: row["status"]
        for row in db.all(
            "SELECT student_email email,status FROM attendance WHERE class_id=%s AND date=%s AND period=%s",
            data.classId, data.date, data.period,
        )
    }
    if members:
        # Only today's members are on the roll. Marks of students who have left are kept.
        places = ",".join(["%s"] * len(members))
        db.run(
            f"DELETE FROM attendance WHERE class_id=%s AND date=%s AND period=%s AND student_email IN ({places})",
            data.classId, data.date, data.period, *members,
        )
        db.conn.exec_driver_sql(
            "INSERT INTO attendance(id,class_id,student_email,date,period,status) VALUES(%s,%s,%s,%s,%s,%s)",
            [
                (
                    uid(),
                    data.classId,
                    e,
                    data.date,
                    data.period,
                    marks[e],
                )
                for e in members
            ],
        )
    if features.ready(db):
        db.run(
            "REPLACE INTO attendance_topics(class_id,date,period,topic) VALUES(%s,%s,%s,%s)",
            data.classId, data.date, data.period, data.topic,
        )
    # Saving a correction only alerts students who are newly marked absent.
    absent = [e for e in members if marks[e] == "Absent" and previous.get(e) != "Absent"]
    send(
        db, ids_by_email(db, absent).values(), "attendance", f"Marked absent: {group['name']}",
        f"{data.date.isoformat()}, period {data.period}. Contact your teacher if this is wrong.", "Attendance",
    )
    return {"ok": True}


class Entry(Model):
    title: Title
    description: Description = ""


class Audience(Entry):
    classId: Title | None = None

    def targets(self, db):
        if self.classId:
            check(
                db.one("SELECT id FROM classes WHERE id=%s", self.classId),
                400,
                "Unknown class",
            )
        return dumps([self.classId] if self.classId else [])


class Notice(Audience):
    priority: Literal["normal", "important", "urgent"] = "normal"
    pinned: bool = False
    expiresOn: date | None = None
    # None keeps the current picture when editing. An empty string removes it.
    image: str | None = Field(default=None, max_length=1_000_000)


class Event(Entry):
    date: AwareDatetime


@router.get("/academic-events")
def calendar(user: User, db: DB):
    return with_locks(db, user, db.all("SELECT * FROM academic_events ORDER BY date"))


@router.post("/academic-events", status_code=201)
def event(data: Event, user: Teacher, db: DB):
    key = uid()
    db.run(
        "INSERT INTO academic_events(id,title,date,description) VALUES(%s,%s,%s,%s)",
        key,
        data.title,
        data.date.astimezone(UTC).isoformat(),
        data.description,
    )
    own(db, user, key)
    return {"ok": True}


def visible(db, user, rows, table):
    if table == "task_submissions":
        return rows
    if user["role"] == "teacher":
        targets = audience_by_record(db, table, "class")
        names = {row["id"]: row["name"] for row in db.all("SELECT id,name FROM classes")}
        for row in rows:
            row["classIds"] = sorted(targets.get(row["id"], ()))
            row["audience"] = sorted(names.get(key, "Removed class") for key in row["classIds"])
        return with_locks(db, user, rows)
    groups = db.all(
        "SELECT c.id,c.department,c.year FROM class_members m JOIN classes c ON c.id=m.class_id WHERE m.email=%s",
        user["email"],
    )
    fields = [("class", "id")]
    if table in ("tasks", "notes"):
        fields += [("department", "department"), ("year", "year")]
    if table == "notices":
        fields = [("class", "id")]
    targets = {field: audience_by_record(db, table, field) for field, _ in fields}
    return [
        row for row in rows
        if all(
            not targets[field].get(row["id"])
            or any(group[key] in targets[field][row["id"]] for group in groups)
            for field, key in fields
        )
    ]


@router.get("/notices")
def notices(user: User, db: DB):
    base = "SELECT n.id,n.title,n.content description,n.author,n.date,COALESCE(n.priority,'normal') priority"
    if not features.ready(db):
        return visible(db, user, db.all(base + " FROM notices n ORDER BY n.date DESC"), "notices")
    rows = db.all(
        base + """,COALESCE(d.pinned,0) pinned,d.expires_on expiresOn,d.image IS NOT NULL hasImage,
        (SELECT COUNT(*) FROM notice_reads r WHERE r.notice_id=n.id) readers,
        EXISTS(SELECT 1 FROM notice_reads r WHERE r.notice_id=n.id AND r.user_id=%s) isRead
        FROM notices n LEFT JOIN notice_details d ON d.notice_id=n.id ORDER BY pinned DESC,n.date DESC""",
        user["id"],
    )
    today = datetime.now(UTC).date()
    student = user["role"] == "student"
    if student:
        # The day itself still counts, in every time zone.
        rows = [row for row in rows if not row["expiresOn"] or row["expiresOn"] >= today - timedelta(days=1)]
    for row in rows:
        row.update(pinned=bool(row["pinned"]), hasImage=bool(row["hasImage"]), read=bool(row.pop("isRead")))
        if student:
            row.pop("readers")
    return visible(db, user, rows, "notices")


def save_notice_details(db, key, data):
    picture = None
    if data.image:
        picture = decode(data.image)
        check(image_type(picture), 400, "Choose a picture.")
    if not features.ready(db):
        check(not picture and not data.pinned and not data.expiresOn, 503, features.PENDING)
        return
    keep = "image" if data.image is None else "VALUES(image)"
    db.run(
        f"""INSERT INTO notice_details(notice_id,pinned,expires_on,image) VALUES(%s,%s,%s,%s)
        ON DUPLICATE KEY UPDATE pinned=VALUES(pinned),expires_on=VALUES(expires_on),image={keep}""",
        key, data.pinned, data.expiresOn, picture,
    )


class Seen(Model):
    ids: list[str] = Field(min_length=1, max_length=200)


@router.post("/notices/read", status_code=204)
def read_notices(data: Seen, user: Student, db: DB):
    features.require(db)
    marks = ",".join(["%s"] * len(data.ids))
    allowed = visible(db, user, db.all(f"SELECT id FROM notices WHERE id IN ({marks})", *data.ids), "notices")
    if allowed:
        db.conn.exec_driver_sql(
            "INSERT IGNORE INTO notice_reads(notice_id,user_id,read_at) VALUES(%s,%s,UTC_TIMESTAMP())",
            [(row["id"], user["id"]) for row in allowed],
        )


@router.get("/notices/{key}/image")
def notice_image(key: str, user: User, db: DB):
    features.require(db)
    rows = visible(db, user, db.all("SELECT notice_id id,image FROM notice_details WHERE notice_id=%s", key), "notices")
    check(rows and rows[0]["image"], 404)
    return Response(rows[0]["image"], media_type=image_type(rows[0]["image"]))


@router.put("/notices/{key}", status_code=204)
def edit_notice(key: str, data: Notice, user: Teacher, db: DB):
    """Correct a notice without alerting everyone a second time."""
    check(db.one("SELECT id FROM notices WHERE id=%s FOR UPDATE", key), 404, "Notice not found.")
    check_owner(db, user, key)
    db.run(
        "UPDATE notices SET title=%s,content=%s,target_classes=%s,priority=%s WHERE id=%s",
        data.title, data.description, data.targets(db), data.priority, key,
    )
    replace_class_targets(db, "notices", key, data.classId)
    save_notice_details(db, key, data)


@router.post("/notices", status_code=201)
def notice(data: Notice, user: Teacher, db: DB):
    key = uid()
    db.run(
        "INSERT INTO notices(id,title,content,author,date,target_classes,priority) VALUES(%s,%s,%s,%s,%s,%s,%s)",
        key,
        data.title,
        data.description,
        user["name"],
        iso(),
        data.targets(db),
        data.priority,
    )
    replace_class_targets(db, "notices", key, data.classId)
    save_notice_details(db, key, data)
    own(db, user, key)
    label = "" if data.priority == "normal" else data.priority.capitalize() + ": "
    send(db, student_ids(db, data.classId), "notice", label + data.title, data.description, "Notices")
    return {"ok": True}


@router.delete("/{section}/{key}", status_code=204)
def remove(
    section: Literal["academic-events", "notices", "notes", "tasks"],
    key: str,
    user: Teacher,
    db: DB,
):
    table = section.replace("-", "_")
    check_owner(db, user, key)
    if table == "tasks":
        check(
            not db.one("SELECT id FROM task_submissions WHERE task_id=%s LIMIT 1", key),
            409,
            "Students have already submitted work, so this assignment is kept.",
        )
    db.run(f"DELETE FROM {table} WHERE id=%s", key)
    forget(db, key)


def upload_limit():
    # Five MB is retained on a persistent host. On Vercel, base64 encoding
    # must fit within the default 4.5 MB function request-body limit.
    return 3_000_000 if env("VERCEL") == "1" else 5_000_000


def upload_body_limit():
    return 4_200_000 if env("VERCEL") == "1" else 8_388_608


def download_chunks(content):
    for offset in range(0, len(content), 256 * 1024):
        yield content[offset:offset + 256 * 1024]


class Attachment(Model):
    filename: Title
    data: str = Field(max_length=7000000)

    def size(self):
        size = len(decode(self.data))
        limit = upload_limit()
        check(0 < size <= limit, 413, f"Choose a non-empty file up to {limit // 1_000_000} MB.")
        return size


class Resource(Audience):
    classId: Title | None
    file: Attachment | None = None
    url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000, pattern=r"^(https?://[^\s<>\"]+)?$")] = ""
    topic: Short(80) = ""

    @model_validator(mode="after")
    def validate_source(self):
        if bool(self.file) == bool(self.url):
            raise ValueError("Add either a file or a link.")
        return self


class Task(Audience):
    classId: Title | None
    deadline: AwareDatetime
    file: Attachment | None
    kind: Literal["homework", "project", "lab", "reading"] = "homework"
    maximum: StrictInt = Field(default=10, ge=1, le=1000)
    allowLate: bool = False


@router.get("/notes")
def notes(user: User, db: DB):
    extra = join = ""
    params = ()
    if features.ready(db):
        extra = ",l.url,EXISTS(SELECT 1 FROM saved_resources s WHERE s.note_id=n.id AND s.user_id=%s) saved"
        join, params = "LEFT JOIN resource_links l ON l.note_id=n.id", (user["id"],)
    rows = db.all(
        f"""SELECT n.id,n.title,n.description,n.filename,n.uploaded_by author,n.size_bytes size,n.upload_date date,
        f.name topic{extra} FROM notes n LEFT JOIN course_folders f ON f.id=n.course_folder_id {join} ORDER BY n.upload_date DESC""",
        *params,
    )
    for row in rows:
        row["saved"] = bool(row.get("saved"))
        row["date"] = row["date"].isoformat() + "Z" if row["date"] else None
    return with_questions(db, "note", visible(db, user, rows, "notes"))


class Saved(Model):
    saved: bool


@router.put("/notes/{key}/saved", status_code=204)
def save_resource(key: str, data: Saved, user: User, db: DB):
    features.require(db)
    check(visible(db, user, db.all("SELECT id FROM notes WHERE id=%s", key), "notes"), 404)
    if data.saved:
        db.run("INSERT IGNORE INTO saved_resources(user_id,note_id) VALUES(%s,%s)", user["id"], key)
    else:
        db.run("DELETE FROM saved_resources WHERE user_id=%s AND note_id=%s", user["id"], key)


def topic_folder(db, name):
    """Reuse the existing course folder table as shared library topics."""
    if not name:
        return None
    row = db.one("SELECT id FROM course_folders WHERE LOWER(name)=LOWER(%s) ORDER BY created_at LIMIT 1", name)
    if row:
        return row["id"]
    key = uid()
    db.run("INSERT INTO course_folders(id,name) VALUES(%s,%s)", key, name)
    return key


@router.post("/notes", status_code=201)
def note(data: Resource, user: Teacher, db: DB):
    if data.url:
        features.require(db)
    key = uid()
    db.run(
        "INSERT INTO notes(id,course_folder_id,title,description,target_classes,filename,file_data,uploaded_by,size_bytes) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        key,
        topic_folder(db, data.topic),
        data.title,
        data.description,
        data.targets(db),
        data.file.filename if data.file else None,
        data.file.data if data.file else None,
        user["name"],
        data.file.size() if data.file else None,
    )
    if data.url:
        db.run("INSERT INTO resource_links(note_id,url) VALUES(%s,%s)", key, data.url)
    replace_class_targets(db, "notes", key, data.classId)
    own(db, user, key)
    send(db, student_ids(db, data.classId), "resource", "New resource: " + data.title, data.topic, "Library")
    return {"ok": True}


PAGE = 30


@router.get("/tasks")
def tasks(user: User, db: DB, older: int | None = None, search: str = ""):
    """Every assignment that is still open and the latest that are past. Earlier ones come page by page or by name."""
    check((older is None or 0 <= older <= 100000) and len(search) <= 200, 400, "Invalid page.")
    ready = features.ready(db)
    now = datetime.now(UTC).isoformat()
    if search:
        term = "%" + search.lower().replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
        found = db.all("SELECT id FROM tasks WHERE LOWER(title) LIKE %s ESCAPE '!' ORDER BY deadline DESC,id", term)
        ids = [row["id"] for row in visible(db, user, found, "tasks")][:60]
    else:
        past = db.all("SELECT id FROM tasks WHERE deadline<%s ORDER BY deadline DESC,id", now)
        ids = [row["id"] for row in visible(db, user, past, "tasks")][older or 0:(older or 0) + PAGE]
        if older is None:
            ids += [row["id"] for row in db.all("SELECT id FROM tasks WHERE deadline>=%s OR deadline IS NULL", now)]
    if not ids:
        return []
    fields = "COALESCE(d.kind,'homework') kind,COALESCE(d.maximum,10) maximum,COALESCE(d.allow_late,0) allowLate" if ready else "'homework' kind,10 maximum,0 allowLate"
    rows = db.all(
        f"""SELECT t.id,title,description,deadline,filename,created_by author,{fields} FROM tasks t
        {"LEFT JOIN task_details d ON d.task_id=t.id" if ready else ""}
        WHERE t.id IN ({",".join(["%s"] * len(ids))}) ORDER BY deadline DESC,t.id""", *ids,
    )
    for row in rows:
        row["allowLate"] = bool(row["allowLate"])
    return with_questions(db, "task", visible(db, user, rows, "tasks"))


def save_task_details(db, key, data):
    if features.ready(db):
        db.run(
            """INSERT INTO task_details(task_id,kind,maximum,allow_late) VALUES(%s,%s,%s,%s)
            ON DUPLICATE KEY UPDATE kind=VALUES(kind),maximum=VALUES(maximum),allow_late=VALUES(allow_late)""",
            key, data.kind, data.maximum, data.allowLate,
        )


@router.put("/tasks/{key}", status_code=204)
def edit_task(key: str, data: Task, user: Teacher, db: DB):
    """Change the wording, deadline or rules. Work already handed in is kept, and so is the file unless a new one is sent."""
    previous = db.one("SELECT deadline FROM tasks WHERE id=%s FOR UPDATE", key)
    check(previous, 404, "Assignment not found.")
    check_owner(db, user, key)
    deadline = data.deadline.astimezone(UTC).isoformat()
    db.run(
        "UPDATE tasks SET title=%s,description=%s,target_classes=%s,deadline=%s WHERE id=%s",
        data.title, data.description, data.targets(db), deadline, key,
    )
    if data.file:
        data.file.size()
        db.run("UPDATE tasks SET filename=%s,file_url=%s WHERE id=%s", data.file.filename, data.file.data, key)
    replace_class_targets(db, "tasks", key, data.classId)
    save_task_details(db, key, data)
    if deadline != previous["deadline"]:
        send(db, student_ids(db, data.classId), "assignment", "Deadline changed: " + data.title,
             data.deadline.astimezone(UTC).strftime("Now due %d %b %Y, %H:%M UTC"), "Assignments")


@router.post("/tasks", status_code=201)
def task(data: Task, user: Teacher, db: DB):
    check(data.deadline > datetime.now(UTC), 400, "Choose a future deadline.")
    if data.file:
        data.file.size()
    key = uid()
    db.run(
        "INSERT INTO tasks(id,title,description,target_classes,filename,file_url,created_by,deadline,type) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,'assignment')",
        key,
        data.title,
        data.description,
        data.targets(db),
        data.file.filename if data.file else None,
        data.file.data if data.file else None,
        user["name"],
        data.deadline.astimezone(UTC).isoformat(),
    )
    replace_class_targets(db, "tasks", key, data.classId)
    save_task_details(db, key, data)
    own(db, user, key)
    due = data.deadline.astimezone(UTC).strftime("Due %d %b %Y, %H:%M UTC")
    send(db, student_ids(db, data.classId), "assignment", "New assignment: " + data.title, due, "Assignments")
    return {"ok": True}


MAX_HAND_INS = 10


class Work(Model):
    taskId: Title
    file: Attachment


@router.post("/task-submissions", status_code=201)
def submit(data: Work, user: Student, db: DB):
    tasks = visible(
        db,
        user,
        db.all(
            "SELECT id,title,deadline,created_by FROM tasks WHERE id=%s",
            data.taskId,
        ),
        "tasks",
    )
    check(tasks, 404)
    late = features.ready(db) and db.one("SELECT 1 FROM task_details WHERE task_id=%s AND allow_late", data.taskId)
    check(
        late or datetime.fromisoformat(tasks[0]["deadline"]).timestamp()
        > datetime.now(UTC).timestamp(),
        409,
        "Deadline passed.",
    )
    data.file.size()
    # Every file is stored in the database. The lock makes two hand-ins at once count each other.
    db.one("SELECT id FROM users WHERE id=%s FOR UPDATE", user["id"])
    sent = db.one("SELECT COUNT(*) total FROM task_submissions WHERE task_id=%s AND student_email=%s", data.taskId, user["email"])
    check(sent["total"] < MAX_HAND_INS, 409, f"You can hand in up to {MAX_HAND_INS} files for one assignment.")
    db.run(
        "INSERT INTO task_submissions(id,task_id,student_name,student_email,filename,file_url,status) VALUES(%s,%s,%s,%s,%s,%s,'pending')",
        uid(),
        data.taskId,
        user["name"],
        user["email"],
        data.file.filename,
        data.file.data,
    )
    return {"ok": True}


@router.get("/task-submissions")
def work(user: User, db: DB, taskId: str = ""):
    graded = features.ready(db)
    fields = "r.score,r.maximum,r.feedback,r.reviewer" if graded else "NULL score,NULL maximum,NULL feedback,NULL reviewer"
    join = "LEFT JOIN work_reviews r ON r.submission_id=s.id" if graded else ""
    if graded:
        fields += ",g.name team,(SELECT COUNT(*) FROM file_comments c WHERE c.submission_id=s.id) comments"
        join += " LEFT JOIN project_groups g ON g.task_id=s.task_id AND g.email=s.student_email"
    where, params = "1=1", ()
    if user["role"] == "student":
        where, params = "s.student_email=%s", (user["email"],)
        if graded:
            # One hand-in counts for the whole project group.
            where = f"({where} OR EXISTS(SELECT 1 FROM project_groups m WHERE m.task_id=s.task_id AND m.name=g.name AND m.email=%s))"
            params *= 2
    elif taskId:
        where, params = "s.task_id=%s", (taskId,)
    else:
        # Everything still to grade, and what came in lately. One assignment's older work is asked for by name.
        where = ("r.submission_id IS NULL OR " if graded else "") + "s.submitted_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 120 DAY)"
    rows = db.all(
        f"""SELECT s.id,s.task_id taskId,student_name name,student_email email,filename,submitted_at submitted,{fields}
        FROM task_submissions s {join} WHERE {where} ORDER BY submitted_at DESC,s.id""", *params,
    )
    teams = {}
    if any(row.get("team") for row in rows):
        ids = list({row["taskId"] for row in rows if row["team"]})
        for member in db.all(f"SELECT task_id,name,email FROM project_groups WHERE task_id IN ({','.join(['%s'] * len(ids))})", *ids):
            teams.setdefault((member["task_id"], member["name"]), []).append(member["email"])
    # Sessions run in UTC. Without the marker, browsers read the time as local.
    for row in rows:
        row["members"] = teams.get((row["taskId"], row.get("team")), [])
        row["submitted"] = row["submitted"].isoformat() + "Z" if row["submitted"] else None
    return rows


class WorkReview(Model):
    score: StrictInt = Field(ge=0, le=1000)
    maximum: StrictInt = Field(ge=1, le=1000)
    feedback: Description = ""


@router.post("/task-submissions/{key}/review", status_code=204)
def review_work(key: str, data: WorkReview, user: Teacher, db: DB):
    features.require(db)
    check(data.score <= data.maximum, 400, "The score cannot be higher than the maximum.")
    row = db.one(
        """SELECT s.student_email email,t.id task,t.title FROM task_submissions s JOIN tasks t ON t.id=s.task_id
        WHERE s.id=%s FOR UPDATE""",
        key,
    )
    check(row, 404, "Submission not found.")
    check_owner(db, user, row["task"])
    db.run(
        """INSERT INTO work_reviews(submission_id,score,maximum,feedback,reviewer,reviewed_at)
        VALUES(%s,%s,%s,%s,%s,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE score=VALUES(score),
          maximum=VALUES(maximum),feedback=VALUES(feedback),reviewer=VALUES(reviewer),reviewed_at=VALUES(reviewed_at)""",
        key, data.score, data.maximum, data.feedback, user["name"],
    )
    db.run("UPDATE task_submissions SET status='graded' WHERE id=%s", key)
    from activities import group_of

    send(
        db, ids_by_email(db, group_of(db, row["task"], row["email"])).values(), "result", "Assignment graded: " + row["title"],
        f"{data.score} of {data.maximum} points", "Assignments",
    )


def stored_file(section, key, user, db):
    table = section.replace("-", "_")
    submission = table == "task_submissions"
    fields = "student_email,task_id" if submission else "title"
    column = "file_data" if table == "notes" else "file_url"
    rows = visible(
        db,
        user,
        db.all(
            f"SELECT id,filename,{fields},{column} payload FROM {table} WHERE id=%s", key
        ),
        table,
    )
    from activities import group_of

    check(
        rows
        and rows[0]["payload"]
        and (
            not submission
            or user["role"] == "teacher"
            or user["email"] in group_of(db, rows[0]["task_id"], rows[0]["student_email"])
        ),
        404,
    )
    return rows[0]["filename"], decode(rows[0]["payload"])


FileSection = Literal["tasks", "notes", "task-submissions"]


@router.get("/{section}/{key}/picture")
def picture(section: FileSection, key: str, user: User, db: DB):
    """Show an attached photo on the page. Anything that is not a picture is only ever downloaded."""
    _, content = stored_file(section, key, user, db)
    kind = image_type(content)
    check(kind, 404)
    return Response(content, media_type=kind)


@router.get("/{section}/{key}/download")
def download(section: FileSection, key: str, user: User, db: DB):
    name, content = stored_file(section, key, user, db)
    filename = quote(name, safe="")
    return StreamingResponse(
        download_chunks(content),
        media_type="application/octet-stream",
        headers={"Content-Disposition": "attachment; filename*=UTF-8''" + filename},
    )
