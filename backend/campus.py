from base64 import b64decode
from binascii import Error
from datetime import UTC, date, datetime
from json import dumps
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import AwareDatetime, Field, StrictInt, StringConstraints

import features
from auth import Email, Student, Teacher, User
from exports import csv_response
from normalization import audience_by_record, replace_class_targets
from notifications import ids_by_email, send, student_ids
from db import DB, Description, Model, Title, check, env, iso, uid

router = APIRouter()


class Group(Model):
    name: Title
    students: list[Email] = Field(min_length=1, max_length=500)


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
        return db.all(
            "SELECT c.id,c.name FROM class_members m JOIN classes c ON c.id=m.class_id WHERE m.email=%s ORDER BY c.name",
            user["email"],
        )
    records = db.all("SELECT id,name FROM classes ORDER BY name")
    members = db.all("SELECT class_id,email FROM class_members ORDER BY email")
    names = names_by_email(db, {member["email"] for member in members})
    memberships = {}
    for member in members:
        memberships.setdefault(member["class_id"], []).append(
            {"email": member["email"], "name": names.get(member["email"].lower())}
        )
    return [dict(c, students=memberships.get(c["id"], [])) for c in records]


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
    return {"ok": True, "id": key}


@router.put("/classes/{key}")
def edit_group(key: str, data: Group, user: Teacher, db: DB):
    """Rename a class or change its members. Recorded attendance is kept."""
    check(db.one("SELECT id FROM classes WHERE id=%s FOR UPDATE", key), 404, "Class not found.")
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
    return {"added": len(added), "removed": len(removed)}


def scoped(db, user, sql):
    if user["role"] == "teacher":
        return db.all(sql)
    return db.all(
        sql.replace(" ORDER BY", " WHERE student_email=%s ORDER BY"), user["email"]
    )


@router.get("/attendance")
def attendance(user: User, db: DB):
    return scoped(
        db,
        user,
        "SELECT a.id,c.name,student_email email,date,period,status FROM attendance a JOIN classes c ON c.id=a.class_id ORDER BY date DESC,period DESC,student_email LIMIT 2000",
    )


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
    return {"recorded": bool(rows), "statuses": {row["email"]: row["status"] for row in rows}}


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


@router.post("/attendance", status_code=201)
def record(data: Roll, user: Teacher, db: DB):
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
    previous = {
        row["email"]: row["status"]
        for row in db.all(
            "SELECT student_email email,status FROM attendance WHERE class_id=%s AND date=%s AND period=%s",
            data.classId, data.date, data.period,
        )
    }
    db.run(
        "DELETE FROM attendance WHERE class_id=%s AND date=%s AND period=%s",
        data.classId,
        data.date,
        data.period,
    )
    if members:
        db.conn.exec_driver_sql(
            "INSERT INTO attendance(id,class_id,student_email,date,period,status) VALUES(%s,%s,%s,%s,%s,%s)",
            [
                (
                    uid(),
                    data.classId,
                    e,
                    data.date,
                    data.period,
                    marks.get(e, "Absent"),
                )
                for e in members
            ],
        )
    # Saving a correction only alerts students who are newly marked absent.
    absent = [e for e in members if e not in marks and previous.get(e) != "Absent"]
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


class Event(Entry):
    date: AwareDatetime


@router.get("/academic-events")
def calendar(user: User, db: DB):
    return db.all("SELECT * FROM academic_events ORDER BY date")


@router.post("/academic-events", status_code=201)
def event(data: Event, user: Teacher, db: DB):
    db.run(
        "INSERT INTO academic_events(id,title,date,description) VALUES(%s,%s,%s,%s)",
        uid(),
        data.title,
        data.date.astimezone(UTC).isoformat(),
        data.description,
    )
    return {"ok": True}


def visible(db, user, rows, table):
    if table == "task_submissions":
        return rows
    if user["role"] == "teacher":
        targets = audience_by_record(db, table, "class")
        names = {row["id"]: row["name"] for row in db.all("SELECT id,name FROM classes")}
        for row in rows:
            row["audience"] = sorted(names.get(key, "Removed class") for key in targets.get(row["id"], ()))
        return rows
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
    return visible(
        db,
        user,
        db.all(
            "SELECT id,title,content description,author,date,COALESCE(priority,'normal') priority FROM notices ORDER BY date DESC"
        ),
        "notices",
    )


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
    if table == "tasks":
        check(
            not db.one("SELECT id FROM task_submissions WHERE task_id=%s LIMIT 1", key),
            409,
            "Students have already submitted work, so this assignment is kept.",
        )
    db.run(f"DELETE FROM {table} WHERE id=%s", key)


def decode(value):
    header, _, body = value.partition(",")
    check(header.startswith("data:") and header.endswith(";base64") and body)
    try:
        content = b64decode(body, validate=True)
    except (Error, ValueError):
        check(False, 400, "Invalid file data")
    return content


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
    file: Attachment
    topic: Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)] = ""


class Task(Audience):
    classId: Title | None
    deadline: AwareDatetime
    file: Attachment | None


@router.get("/notes")
def notes(user: User, db: DB):
    return visible(
        db,
        user,
        db.all(
            """SELECT n.id,n.title,n.description,n.filename,n.uploaded_by author,n.size_bytes size,n.upload_date date,
            f.name topic FROM notes n LEFT JOIN course_folders f ON f.id=n.course_folder_id ORDER BY n.upload_date DESC"""
        ),
        "notes",
    )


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
    key = uid()
    db.run(
        "INSERT INTO notes(id,course_folder_id,title,description,target_classes,filename,file_data,uploaded_by,size_bytes) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        key,
        topic_folder(db, data.topic),
        data.title,
        data.description,
        data.targets(db),
        data.file.filename,
        data.file.data,
        user["name"],
        data.file.size(),
    )
    replace_class_targets(db, "notes", key, data.classId)
    send(db, student_ids(db, data.classId), "resource", "New resource: " + data.title, data.topic, "Library")
    return {"ok": True}


@router.get("/tasks")
def tasks(user: User, db: DB):
    return visible(
        db,
        user,
        db.all(
            "SELECT id,title,description,deadline,filename,created_by author,target_classes,target_departments,target_years FROM tasks ORDER BY deadline DESC"
        ),
        "tasks",
    )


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
    due = data.deadline.astimezone(UTC).strftime("Due %d %b %Y, %H:%M UTC")
    send(db, student_ids(db, data.classId), "assignment", "New assignment: " + data.title, due, "Assignments")
    return {"ok": True}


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
    check(
        datetime.fromisoformat(tasks[0]["deadline"]).timestamp()
        > datetime.now(UTC).timestamp(),
        409,
        "Deadline passed.",
    )
    data.file.size()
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
def work(user: User, db: DB):
    graded = features.ready(db)
    fields = "r.score,r.maximum,r.feedback,r.reviewer" if graded else "NULL score,NULL maximum,NULL feedback,NULL reviewer"
    join = "LEFT JOIN work_reviews r ON r.submission_id=s.id" if graded else ""
    rows = scoped(
        db,
        user,
        f"SELECT s.id,task_id taskId,student_name name,student_email email,filename,submitted_at submitted,{fields} FROM task_submissions s {join} ORDER BY submitted_at DESC",
    )
    # Sessions run in UTC. Without the marker, browsers read the time as local.
    for row in rows:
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
        """SELECT s.student_email email,t.title FROM task_submissions s JOIN tasks t ON t.id=s.task_id
        WHERE s.id=%s FOR UPDATE""",
        key,
    )
    check(row, 404, "Submission not found.")
    db.run(
        """INSERT INTO work_reviews(submission_id,score,maximum,feedback,reviewer,reviewed_at)
        VALUES(%s,%s,%s,%s,%s,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE score=VALUES(score),
          maximum=VALUES(maximum),feedback=VALUES(feedback),reviewer=VALUES(reviewer),reviewed_at=VALUES(reviewed_at)""",
        key, data.score, data.maximum, data.feedback, user["name"],
    )
    db.run("UPDATE task_submissions SET status='graded' WHERE id=%s", key)
    send(
        db, ids_by_email(db, [row["email"]]).values(), "result", "Assignment graded: " + row["title"],
        f"{data.score} of {data.maximum} points", "Assignments",
    )


@router.get("/{section}/{key}/download")
def download(
    section: Literal["tasks", "notes", "task-submissions"], key: str, user: User, db: DB
):
    table = section.replace("-", "_")
    submission = table == "task_submissions"
    fields = "student_email" if submission else "title"
    column = "file_data" if table == "notes" else "file_url"
    rows = visible(
        db,
        user,
        db.all(
            f"SELECT id,filename,{fields},{column} payload FROM {table} WHERE id=%s", key
        ),
        table,
    )
    check(
        rows
        and rows[0]["payload"]
        and (
            not submission
            or user["role"] == "teacher"
            or rows[0]["student_email"] == user["email"]
        ),
        404,
    )
    filename = quote(rows[0]["filename"], safe="")
    return StreamingResponse(
        download_chunks(decode(rows[0]["payload"])),
        media_type="application/octet-stream",
        headers={"Content-Disposition": "attachment; filename*=UTF-8''" + filename},
    )
