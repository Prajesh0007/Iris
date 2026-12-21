import time
from datetime import UTC, datetime
from json import dumps
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import AwareDatetime, Field, StrictInt, model_validator

from auth import Student, Teacher, User
from db import DB, Database, Description, Model, Title, check, engine, iso, parse, uid

router = APIRouter()


def now():
    return time.time_ns() // 1000000


class Question(Model):
    type: Literal["mcq", "written", "coding"]
    questionText: str = Field(min_length=1, max_length=5000)
    points: StrictInt = Field(ge=1, le=100)
    options: list[Title] | None = Field(default=None, min_length=2, max_length=6)
    correctOptionIndex: StrictInt | None = None

    @model_validator(mode="after")
    def validate_options(self):
        if not self.questionText.strip():
            raise ValueError("Provide a prompt")
        if self.type == "mcq":
            options = self.options or []
            if (
                self.correctOptionIndex is None
                or not 0 <= self.correctOptionIndex < len(options)
                or len(set(options)) != len(options)
            ):
                raise ValueError("Provide distinct options and a correct answer")
        return self


class Exam(Model):
    title: Title
    subject: Title
    kind: Literal["exam", "interview"]
    description: Description = ""
    durationMinutes: StrictInt = Field(ge=1, le=360)
    startTime: AwareDatetime | None
    classId: Title | None
    questions: list[Question] = Field(min_length=1, max_length=50)


@router.post("/exams", status_code=201)
def create(data: Exam, user: Teacher, db: DB):
    if data.classId:
        check(
            db.one("SELECT id FROM classes WHERE id=%s", data.classId),
            400,
            "Unknown class",
        )
    key = uid()
    questions = [
        dict(q.model_dump(exclude_none=True), id=uid()) for q in data.questions
    ]
    db.run(
        """INSERT INTO exams(id,title,subject,description,kind,duration_minutes,start_time,author,owner_id,created_at,questions,target_classes)
    VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        key,
        data.title,
        data.subject,
        data.description,
        data.kind,
        data.durationMinutes,
        data.startTime.astimezone(UTC).isoformat() if data.startTime else None,
        user["name"],
        user["id"],
        iso(),
        dumps(questions),
        dumps([data.classId] if data.classId else []),
    )
    return {"id": key}


@router.get("/exams")
def catalog(user: User, db: DB):
    teacher = user["role"] == "teacher"
    scope = (
        "owner_id=%s"
        if teacher
        else """owner_id IS NOT NULL AND (JSON_LENGTH(target_classes)=0 OR EXISTS(
    SELECT 1 FROM classes c WHERE JSON_CONTAINS(e.target_classes,JSON_QUOTE(c.id)) AND JSON_CONTAINS(c.students,JSON_OBJECT('email',%s))))"""
    )
    return db.all(
        f"""SELECT e.id,title,subject,description,kind,duration_minutes durationMinutes,start_time startTime,author,JSON_LENGTH(questions) count,a.deadline,a.finished
    FROM exams e LEFT JOIN attempts a ON a.exam_id=e.id AND a.user_id=%s
    WHERE (archived=0 OR a.finished=0) AND {scope} ORDER BY created_at DESC""",
        user["id"],
        user["id"] if teacher else user["email"],
    )


@router.get("/exams/{key}")
def preview(key: str, user: Teacher, db: DB):
    row = db.one(
        "SELECT questions,target_classes FROM exams WHERE id=%s AND owner_id=%s",
        key,
        user["id"],
    )
    check(row, 404)
    return {
        "questions": parse(row["questions"]),
        "classes": parse(row["target_classes"]),
    }


@router.delete("/exams/{key}", status_code=204)
def archive(key: str, user: Teacher, db: DB):
    check(
        db.run(
            "UPDATE exams SET archived=1 WHERE id=%s AND owner_id=%s", key, user["id"]
        ).rowcount,
        404,
    )


@router.get("/exams/{key}/progress")
def progress(key: str, user: Teacher, db: DB):
    return db.all(
        """SELECT u.name,u.email,a.deadline,JSON_LENGTH(a.answers) saved,a.finished FROM attempts a
    JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id
    WHERE e.owner_id=%s AND a.exam_id=%s ORDER BY a.finished,a.started""",
        user["id"],
        key,
    )


@router.post("/exams/{key}/start")
def start(key: str, user: Student, db: DB):
    exam = db.one(
        """SELECT id,questions,duration_minutes,start_time,target_classes FROM exams WHERE id=%s AND owner_id IS NOT NULL
    AND (archived=0 OR EXISTS (SELECT 1 FROM attempts a WHERE a.exam_id=exams.id AND a.user_id=%s AND a.finished=0))""",
        key,
        user["id"],
    )
    check(exam, 404, "Assessment unavailable")
    targets = parse(exam["target_classes"])
    if targets:
        classes = db.all(
            "SELECT id FROM classes WHERE JSON_CONTAINS(students,JSON_OBJECT('email',%s))",
            user["email"],
        )
        check(any(c["id"] in targets for c in classes), 403)
    check(
        not exam["start_time"]
        or datetime.fromisoformat(exam["start_time"]).timestamp() <= time.time(),
        403,
        "This session has not opened yet.",
    )
    started = now()
    db.run(
        "INSERT INTO attempts(id,exam_id,user_id,started,deadline,answers) VALUES(%s,%s,%s,%s,%s,'{}') ON DUPLICATE KEY UPDATE id=id",
        uid(),
        key,
        user["id"],
        started,
        started + exam["duration_minutes"] * 60000,
    )
    a = db.one(
        "SELECT * FROM attempts WHERE user_id=%s AND exam_id=%s FOR UPDATE",
        user["id"],
        key,
    )
    remaining = a["deadline"] - now()
    check(
        not a["finished"] and remaining > 0,
        409,
        "Attempt closed. Refresh results shortly.",
    )
    questions = [
        {k: q[k] for k in ("id", "type", "questionText", "points", "options") if k in q}
        for q in parse(exam["questions"])
    ]
    return {
        "id": a["id"],
        "questions": questions,
        "answers": parse(a["answers"]),
        "remaining": remaining,
    }


class Answers(Model):
    answers: dict[str, Annotated[str, Field(max_length=12000)] | StrictInt] = Field(
        max_length=50
    )


def write(db, key, user=None, values=None, submit=True):
    # Serialize autosave, manual submission and expiry for one attempt only.
    a = db.one("SELECT * FROM attempts WHERE id=%s FOR UPDATE", key)
    check(a and (not user or user["id"] == a["user_id"]), 404)
    if a["finished"]:
        return {"finished": True}
    expired = now() >= a["deadline"]
    check(user or expired, 409)
    saved = parse(a["answers"]) if expired else values
    exam = db.one("SELECT questions,title FROM exams WHERE id=%s", a["exam_id"])
    questions = parse(exam["questions"])
    check(saved.keys() <= {q["id"] for q in questions})
    for q in questions:
        answer = saved.get(q["id"])
        if answer is not None:
            check(
                (type(answer) is int and 0 <= answer < len(q["options"]))
                if q["type"] == "mcq"
                else isinstance(answer, str)
            )
    finished = submit or expired
    db.run(
        "UPDATE attempts SET answers=%s,finished=%s WHERE id=%s",
        dumps(saved),
        finished,
        key,
    )
    if not finished:
        return {"finished": False}
    candidate = db.one("SELECT name,email FROM users WHERE id=%s", a["user_id"])
    details = []
    for q in questions:
        answer = saved.get(q["id"])
        earned = None
        if q["type"] == "mcq":
            earned = q["points"] if answer == q["correctOptionIndex"] else 0
            answer = q["options"][answer] if answer is not None else ""
        details.append(
            {
                "question": q["questionText"],
                "type": q["type"],
                "answer": answer or "",
                "points": q["points"],
                "earned": earned,
            }
        )
    status = "Pending review" if any(q["earned"] is None for q in details) else "Graded"
    db.run(
        """INSERT INTO submissions(id,exam_id,exam_title,candidate_name,candidate_email,status,score,max_score,answers,started_at,submitted_at)
    VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        key,
        a["exam_id"],
        exam["title"],
        candidate["name"],
        candidate["email"],
        status,
        sum(q["earned"] or 0 for q in details),
        sum(q["points"] for q in details),
        dumps(details),
        iso(a["started"]),
        iso(),
    )
    return {"finished": True, "expired": expired}


def expire():
    with engine.connect() as conn:
        pending = Database(conn).all(
            "SELECT id FROM attempts WHERE finished=0 AND deadline<=%s LIMIT 100", now()
        )
    for row in pending:
        with engine.begin() as conn:
            write(Database(conn), row["id"])


@router.post("/attempts/{key}/{action}")
def update(
    key: str, action: Literal["submit", "save"], data: Answers, user: Student, db: DB
):
    return write(db, key, user, data.answers, action == "submit")


def visibility(user):
    return (
        ("e.owner_id=%s", user["id"])
        if user["role"] == "teacher"
        else ("candidate_email=%s", user["email"])
    )


@router.get("/submissions")
def results(user: User, db: DB):
    scope, value = visibility(user)
    return db.all(
        f"""SELECT s.id,exam_title title,e.kind,candidate_name name,candidate_email email,status,score,max_score maximum,submitted_at submittedAt,feedback
    FROM submissions s JOIN exams e ON e.id=s.exam_id WHERE {scope} ORDER BY submitted_at DESC""",
        value,
    )


@router.get("/submissions/{key}")
def detail(key: str, user: User, db: DB):
    scope, value = visibility(user)
    row = db.one(
        f"SELECT s.answers FROM submissions s JOIN exams e ON e.id=s.exam_id WHERE s.id=%s AND {scope}",
        key,
        value,
    )
    check(row, 404)
    return parse(row["answers"])


class Review(Model):
    points: list[StrictInt]
    feedback: str = Field(min_length=1, max_length=5000)


@router.post("/submissions/{key}/review", status_code=204)
def review(key: str, data: Review, user: Teacher, db: DB):
    answers = detail(key, user, db)
    check(len(answers) == len(data.points) and data.feedback.strip())
    for q, p in zip(answers, data.points):
        check(0 <= p <= q["points"] and (q["type"] != "mcq" or p == q["earned"]))
        q["earned"] = p
    db.run(
        "UPDATE submissions SET answers=%s,score=%s,feedback=%s,status='Graded' WHERE id=%s",
        dumps(answers),
        sum(data.points),
        data.feedback.strip(),
        key,
    )
