from base64 import b64decode
from binascii import Error
from datetime import UTC, date, datetime
from json import dumps
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Response
from pydantic import AwareDatetime, Field, StrictInt

from auth import Email, Student, Teacher, User
from db import DB, Description, Model, Title, check, iso, parse, uid

router = APIRouter()


class Group(Model):
    name: Title
    students: list[Email] = Field(min_length=1, max_length=500)


@router.get("/classes")
def classes(user: User, db: DB):
    if user["role"] == "student":
        return db.all(
            "SELECT c.id,c.name FROM class_members m JOIN classes c ON c.id=m.class_id WHERE m.email=%s ORDER BY c.name",
            user["email"],
        )
    return [
        dict(c, students=parse(c["students"]))
        for c in db.all("SELECT id,name,students FROM classes ORDER BY name")
    ]


@router.post("/classes", status_code=201)
def create_group(data: Group, user: Teacher, db: DB):
    key = uid()
    emails = list(dict.fromkeys(data.students))
    db.run(
        "INSERT INTO classes(id,name,students) VALUES(%s,%s,%s)",
        key,
        data.name,
        dumps([{"email": e} for e in emails]),
    )
    db.conn.exec_driver_sql(
        "INSERT INTO class_members(class_id,email) VALUES (%s,%s)",
        [(key, email) for email in emails],
    )
    return {"ok": True, "id": key}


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
        "SELECT a.id,c.name,student_email email,date,period,status FROM attendance a JOIN classes c ON c.id=a.class_id ORDER BY date DESC,period DESC",
    )


class Roll(Model):
    classId: Title
    date: date
    period: StrictInt = Field(ge=1, le=24)
    present: list[Email]


@router.post("/attendance", status_code=201)
def record(data: Roll, user: Teacher, db: DB):
    group = db.one("SELECT students FROM classes WHERE id=%s FOR UPDATE", data.classId)
    check(group, 404)
    members = {
        row["email"]
        for row in db.all(
            "SELECT email FROM class_members WHERE class_id=%s", data.classId
        )
    }
    present = set(data.present)
    check(present <= members)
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
                    "Present" if e in present else "Absent",
                )
                for e in members
            ],
        )
    return {"ok": True}


class Notice(Model):
    title: Title
    description: Description = ""


class Event(Notice):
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


def visible(db, user, rows):
    if user["role"] == "teacher":
        return rows
    groups = db.all(
        "SELECT c.id,c.department,c.year FROM class_members m JOIN classes c ON c.id=m.class_id WHERE m.email=%s",
        user["email"],
    )

    def matches(row):
        for field, key in (
            ("target_classes", "id"),
            ("target_departments", "department"),
            ("target_years", "year"),
        ):
            targets = parse(row.get(field))
            if targets and not any(g[key] in targets for g in groups):
                return False
        return True

    return list(filter(matches, rows))


@router.get("/notices")
def notices(user: User, db: DB):
    return visible(
        db,
        user,
        db.all(
            "SELECT id,title,content description,author,date,target_classes FROM notices ORDER BY date DESC"
        ),
    )


@router.post("/notices", status_code=201)
def notice(data: Notice, user: Teacher, db: DB):
    db.run(
        "INSERT INTO notices(id,title,content,author,date,target_classes) VALUES(%s,%s,%s,%s,%s,'[]')",
        uid(),
        data.title,
        data.description,
        user["name"],
        iso(),
    )
    return {"ok": True}


@router.delete("/{section}/{key}", status_code=204)
def remove(
    section: Literal["academic-events", "notices", "notes"],
    key: str,
    user: Teacher,
    db: DB,
):
    table = section.replace("-", "_")
    db.run(f"DELETE FROM {table} WHERE id=%s", key)


def decode(value):
    header, _, body = value.partition(",")
    check(header.startswith("data:") and header.endswith(";base64") and body)
    try:
        content = b64decode(body, validate=True)
    except (Error, ValueError):
        check(False, 400, "Invalid file data")
    return content


class Attachment(Model):
    filename: Title
    data: str = Field(max_length=7000000)

    def size(self):
        size = len(decode(self.data))
        check(size <= 5000000, 413, "File exceeds 5 MB")
        return size


class Resource(Notice):
    classId: Title | None
    file: Attachment

    def targets(self, db):
        if self.classId:
            check(
                db.one("SELECT id FROM classes WHERE id=%s", self.classId),
                400,
                "Unknown class",
            )
        return dumps([self.classId] if self.classId else [])


class Task(Resource):
    deadline: AwareDatetime
    file: Attachment | None


@router.get("/notes")
def notes(user: User, db: DB):
    return visible(
        db,
        user,
        db.all(
            "SELECT id,title,description,filename,uploaded_by author,target_classes,target_departments,target_years FROM notes ORDER BY upload_date DESC"
        ),
    )


@router.post("/notes", status_code=201)
def note(data: Resource, user: Teacher, db: DB):
    db.run(
        "INSERT INTO notes(id,title,description,target_classes,filename,file_data,uploaded_by,size_bytes) VALUES(%s,%s,%s,%s,%s,%s,%s,%s)",
        uid(),
        data.title,
        data.description,
        data.targets(db),
        data.file.filename,
        data.file.data,
        user["name"],
        data.file.size(),
    )
    return {"ok": True}


@router.get("/tasks")
def tasks(user: User, db: DB):
    return visible(
        db,
        user,
        db.all(
            "SELECT id,title,description,deadline,filename,created_by author,target_classes,target_departments,target_years FROM tasks ORDER BY deadline DESC"
        ),
    )


@router.post("/tasks", status_code=201)
def task(data: Task, user: Teacher, db: DB):
    check(data.deadline > datetime.now(UTC), 400, "Choose a future deadline.")
    if data.file:
        data.file.size()
    db.run(
        "INSERT INTO tasks(id,title,description,target_classes,filename,file_url,created_by,deadline,type) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,'assignment')",
        uid(),
        data.title,
        data.description,
        data.targets(db),
        data.file.filename if data.file else None,
        data.file.data if data.file else None,
        user["name"],
        data.deadline.astimezone(UTC).isoformat(),
    )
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
            "SELECT deadline,target_classes,target_departments,target_years FROM tasks WHERE id=%s",
            data.taskId,
        ),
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
    return scoped(
        db,
        user,
        "SELECT id,task_id taskId,student_email email,filename,submitted_at submitted FROM task_submissions ORDER BY submitted_at DESC",
    )


@router.get("/{section}/{key}/download")
def download(
    section: Literal["tasks", "notes", "task-submissions"], key: str, user: User, db: DB
):
    table = section.replace("-", "_")
    submission = table == "task_submissions"
    fields = (
        "student_email"
        if submission
        else "target_classes,target_departments,target_years"
    )
    column = "file_data" if table == "notes" else "file_url"
    rows = visible(
        db,
        user,
        db.all(
            f"SELECT filename,{fields},{column} payload FROM {table} WHERE id=%s", key
        ),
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
    return Response(
        decode(rows[0]["payload"]),
        media_type="application/octet-stream",
        headers={"Content-Disposition": "attachment; filename*=UTF-8''" + filename},
    )
