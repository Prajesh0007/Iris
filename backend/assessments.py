import time
from datetime import UTC, datetime
from hashlib import sha256
from json import dumps
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import AwareDatetime, Field, StrictInt, model_validator

from auth import Student, Teacher, User
from normalization import (
    class_target_refs,
    class_targets,
    read_attempt_answers,
    read_attempt_flags,
    replace_attempt_data,
    replace_class_targets,
)
from db import DB, Database, Description, Model, Title, check, engine, iso, parse, uid

router = APIRouter()


def now():
    return time.time_ns() // 1000000


class Question(Model):
    type: Literal["mcq", "multiple", "exact", "written", "coding"]
    questionText: str = Field(min_length=1, max_length=5000)
    points: StrictInt = Field(ge=1, le=100)
    options: list[Title] | None = Field(default=None, min_length=2, max_length=6)
    correctOptionIndex: StrictInt | None = None
    correctOptionIndexes: list[StrictInt] | None = Field(
        default=None, min_length=2, max_length=6
    )

    exactAnswer: Title | None = None
    difficulty: Literal["foundation", "intermediate", "advanced"] = "foundation"
    category: str = Field(default="", max_length=120)
    scoring: Literal["exact", "partial"] = "exact"
    penalty: StrictInt = Field(default=0, ge=0, le=100)

    @model_validator(mode="after")
    def validate_options(self):
        if not self.questionText.strip():
            raise ValueError("Provide a prompt")
        if (self.type == "exact") != (self.exactAnswer is not None):
            raise ValueError("Provide an exact answer for short-answer questions.")
        if self.scoring == "partial" and self.type != "multiple":
            raise ValueError(
                "Partial scoring applies only to multiple-answer questions."
            )
        if self.penalty > self.points or (
            self.penalty and self.type in ("written", "coding")
        ):
            raise ValueError(
                "A wrong-answer penalty may not exceed the available points."
            )
        options = self.options or []
        if self.type in ("mcq", "multiple"):
            indexes = (
                [self.correctOptionIndex]
                if self.type == "mcq"
                else self.correctOptionIndexes or []
            )
            if (
                not indexes
                or len(options) != len(set(options))
                or len(indexes) != len(set(indexes))
                or any(
                    index is None or not 0 <= index < len(options) for index in indexes
                )
                or (self.type == "mcq" and self.correctOptionIndexes is not None)
                or (self.type == "multiple" and self.correctOptionIndex is not None)
            ):
                raise ValueError(
                    "Provide distinct choices and mark the correct answers."
                )
        elif (
            self.options is not None
            or self.correctOptionIndex is not None
            or self.correctOptionIndexes is not None
        ):
            raise ValueError("Only choice questions can have options or answer keys.")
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
    publicationState: Literal["draft", "published"] = "published"
    shuffleQuestions: bool = False
    passPercent: StrictInt = Field(default=60, ge=0, le=100)


def validate_class(db, class_id):
    if class_id:
        check(
            db.one("SELECT id FROM classes WHERE id=%s", class_id), 400, "Unknown class"
        )


def save_questions(db, exam_id, questions):
    for position, question in enumerate(questions):
        key = uid()
        db.run(
            """INSERT INTO assessment_questions
            (id,exam_id,position,response_type,prompt,points,difficulty,category,scoring,penalty)
            VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            key,
            exam_id,
            position,
            question.type,
            question.questionText,
            question.points,
            question.difficulty,
            question.category,
            question.scoring,
            question.penalty,
        )
        for index, label in enumerate(question.options or []):
            db.run("INSERT INTO assessment_options VALUES(%s,%s,%s)", key, index, label)
        if question.type in ("mcq", "multiple", "exact"):
            indexes = (
                [question.correctOptionIndex]
                if question.type == "mcq"
                else question.correctOptionIndexes
            )
            db.run(
                "INSERT INTO assessment_answer_keys VALUES(%s,%s,%s)",
                key,
                dumps(indexes),
                question.exactAnswer,
            )
            for index in indexes or []:
                db.run("INSERT INTO assessment_correct_options VALUES(%s,%s)", key, index)

def read_questions(db, exam):
    if exam["questions"] is not None:
        # Legacy exams keep their original IDs and answer snapshots.
        return parse(exam["questions"])
    rows = db.all(
        """SELECT q.id,q.response_type type,q.prompt questionText,q.points,q.difficulty,q.category,
               q.scoring,q.penalty,k.option_indexes,k.exact_text
        FROM assessment_questions q LEFT JOIN assessment_answer_keys k ON k.question_id=q.id
        WHERE q.exam_id=%s ORDER BY q.position""",
        exam["id"],
    )
    options = {}
    for choice in db.all(
        """SELECT o.question_id,o.label FROM assessment_options o
        JOIN assessment_questions q ON q.id=o.question_id
        WHERE q.exam_id=%s ORDER BY o.question_id,o.position""",
        exam["id"],
    ):
        options.setdefault(choice["question_id"], []).append(choice["label"])
    correct = {}
    for choice in db.all(
        """SELECT c.question_id,c.position FROM assessment_correct_options c
        JOIN assessment_questions q ON q.id=c.question_id
        WHERE q.exam_id=%s ORDER BY c.question_id,c.position""", exam["id"]
    ):
        correct.setdefault(choice["question_id"], []).append(choice["position"])
    for row in rows:
        row.pop("option_indexes")
        exact = row.pop("exact_text")
        indexes = correct.get(row["id"], [])
        if row["type"] == "mcq":
            row.update(options=options[row["id"]], correctOptionIndex=indexes[0])
        elif row["type"] == "multiple":
            row.update(options=options[row["id"]], correctOptionIndexes=indexes)
        elif row["type"] == "exact":
            row["exactAnswer"] = exact
    return rows


def exam_values(data):
    return (
        data.title,
        data.subject,
        data.description,
        data.kind,
        data.durationMinutes,
        data.startTime.astimezone(UTC).isoformat() if data.startTime else None,
        dumps([data.classId] if data.classId else []),
        data.publicationState,
        data.shuffleQuestions,
        data.passPercent,
    )


@router.post("/exams", status_code=201)
def create(data: Exam, user: Teacher, db: DB):
    validate_class(db, data.classId)
    key = uid()
    db.run(
        """INSERT INTO exams(id,author,owner_id,created_at,title,subject,description,kind,duration_minutes,
           start_time,target_classes,publication_state,shuffle_questions,pass_percent)
        VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        key,
        user["name"],
        user["id"],
        iso(),
        *exam_values(data),
    )
    replace_class_targets(db, "exams", key, data.classId)
    save_questions(db, key, data.questions)
    return {"id": key}


def owned_exam(db, key, user, lock=False):
    query = "SELECT * FROM exams WHERE id=%s AND owner_id=%s AND archived=0"
    row = db.one(query + (" FOR UPDATE" if lock else ""), key, user["id"])
    check(row, 404)
    return row


def exam_detail(db, row):
    return {
        "title": row["title"],
        "subject": row["subject"],
        "description": row["description"] or "",
        "kind": row["kind"],
        "durationMinutes": row["duration_minutes"],
        "startTime": row["start_time"],
        "classes": class_targets(db, "exams", row["id"]),
        "publicationState": row["publication_state"],
        "shuffleQuestions": bool(row["shuffle_questions"]),
        "passPercent": row["pass_percent"],
        "questions": read_questions(db, row),
        "editable": not db.one(
            "SELECT id FROM attempts WHERE exam_id=%s LIMIT 1", row["id"]
        ),
    }


@router.put("/exams/{key}")
def edit(key: str, data: Exam, user: Teacher, db: DB):
    owned_exam(db, key, user, lock=True)
    check(
        not db.one("SELECT id FROM attempts WHERE exam_id=%s LIMIT 1", key),
        409,
        "Duplicate this exam to edit it after a student has started.",
    )
    validate_class(db, data.classId)
    db.run(
        """UPDATE exams SET title=%s,subject=%s,description=%s,kind=%s,duration_minutes=%s,start_time=%s,
        target_classes=%s,publication_state=%s,shuffle_questions=%s,pass_percent=%s,questions=NULL WHERE id=%s""",
        *exam_values(data),
        key,
    )
    db.run("DELETE FROM assessment_questions WHERE exam_id=%s", key)
    replace_class_targets(db, "exams", key, data.classId)
    save_questions(db, key, data.questions)
    return {"id": key}


@router.post("/exams/{key}/duplicate", status_code=201)
def duplicate(key: str, user: Teacher, db: DB):
    detail = exam_detail(db, owned_exam(db, key, user, lock=True))
    classes = detail.pop("classes") or []
    detail.pop("editable")
    detail.update(
        title=detail["title"][:193] + " (copy)",
        classId=classes[0] if classes else None,
        publicationState="draft",
        startTime=None,
    )
    for question in detail["questions"]:
        question.pop("id")
    return create(Exam.model_validate(detail), user, db)


@router.get("/exams")
def catalog(user: User, db: DB):
    expire_visible(db, user)
    teacher = user["role"] == "teacher"
    scope = (
        "owner_id=%s"
        if teacher
        else """owner_id IS NOT NULL AND publication_state='published' AND (e.target_classes IS NOT NULL AND (NOT EXISTS(SELECT 1 FROM exams_class_targets t WHERE t.record_id=e.id) OR EXISTS(
    SELECT 1 FROM exams_class_targets t JOIN class_members m ON m.class_id=t.class_id WHERE t.record_id=e.id AND m.email=%s)))"""
    )
    return db.all(
        f"""SELECT e.id,title,subject,description,kind,duration_minutes durationMinutes,start_time startTime,author,e.publication_state publicationState,COALESCE(JSON_LENGTH(questions),(SELECT COUNT(*) FROM assessment_questions q WHERE q.exam_id=e.id)) count,a.deadline,a.finished
    FROM exams e LEFT JOIN attempts a ON a.exam_id=e.id AND a.user_id=%s
    WHERE (archived=0 OR a.finished=0) AND {scope} ORDER BY created_at DESC""",
        user["id"],
        user["id"] if teacher else user["email"],
    )


@router.get("/exams/{key}")
def preview(key: str, user: Teacher, db: DB):
    return exam_detail(db, owned_exam(db, key, user))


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
    expire_visible(db, user, key)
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
        """SELECT id,questions,duration_minutes,start_time,target_classes,shuffle_questions FROM exams WHERE id=%s AND owner_id IS NOT NULL AND publication_state='published'
    AND (archived=0 OR EXISTS (SELECT 1 FROM attempts a WHERE a.exam_id=exams.id AND a.user_id=%s AND a.finished=0)) FOR UPDATE""",
        key,
        user["id"],
    )
    check(exam, 404, "Assessment unavailable")
    targets = class_target_refs(db, "exams", key)
    if targets:
        classes = db.all(
            "SELECT class_id id FROM class_members WHERE email=%s",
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
        for q in read_questions(db, exam)
    ]
    if exam["shuffle_questions"]:
        questions.sort(key=lambda q: sha256((a["id"] + q["id"]).encode()).digest())
    return {
        "id": a["id"],
        "questions": questions,
        "answers": read_attempt_answers(db, a["id"]),
        "remaining": remaining,
        "reviewFlags": read_attempt_flags(db, a["id"]),
        "revision": a["answer_revision"],
    }


class Answers(Model):
    answers: dict[
        str,
        Annotated[str, Field(max_length=12000)]
        | StrictInt
        | Annotated[list[StrictInt], Field(max_length=6)],
    ] = Field(max_length=50)
    reviewFlags: list[str] | None = Field(default=None, max_length=50)
    revision: StrictInt | None = Field(default=None, ge=0)


def write(
    db, key, user=None, values=None, submit=True, review_flags=None, revision=None
):
    # Serialize autosave, manual submission and expiry for one attempt only.
    a = db.one("SELECT * FROM attempts WHERE id=%s FOR UPDATE", key)
    check(a and (not user or user["id"] == a["user_id"]), 404)
    if a["finished"]:
        return {"finished": True}
    expired = now() >= a["deadline"]
    check(user or expired, 409)
    if not expired and revision is not None:
        check(
            revision == a["answer_revision"],
            409,
            "Your attempt has a newer saved version. Reload this page and resume to review your answers.",
        )
    saved = read_attempt_answers(db, a["id"]) if expired else values
    exam = db.one("SELECT id,questions,title FROM exams WHERE id=%s", a["exam_id"])
    questions = read_questions(db, exam)
    question_ids = {q["id"] for q in questions}
    check(saved.keys() <= question_ids)
    if review_flags is not None and not expired:
        check(set(review_flags) <= question_ids)
        db.run(
            "UPDATE attempts SET review_flags=%s WHERE id=%s",
            dumps(sorted(set(review_flags))),
            key,
        )
    for q in questions:
        answer = saved.get(q["id"])
        if q["type"] == "multiple" and answer is not None:
            check(
                isinstance(answer, list)
                and len(answer) == len(set(answer))
                and all(0 <= choice < len(q["options"]) for choice in answer),
                message="Provide distinct valid option indexes.",
            )
        elif answer is not None:
            check(
                (type(answer) is int and 0 <= answer < len(q["options"]))
                if q["type"] == "mcq"
                else isinstance(answer, str)
            )
    replace_attempt_data(db, a, saved, review_flags if not expired else None)
    finished = submit or expired
    db.run(
        "UPDATE attempts SET answers=%s,finished=%s,answer_revision=answer_revision+1 WHERE id=%s",
        dumps(saved),
        finished,
        key,
    )
    if not finished:
        return {"finished": False, "revision": a["answer_revision"] + 1}
    candidate = db.one("SELECT name,email FROM users WHERE id=%s", a["user_id"])
    details = []
    for q in questions:
        answer = saved.get(q["id"])
        earned = None
        correct = None
        if q["type"] == "mcq":
            correct = answer == q["correctOptionIndex"]
            earned = q["points"] if correct else 0
            answer = q["options"][answer] if answer is not None else ""
        elif q["type"] == "exact":
            answer = (answer or "").strip()
            correct = answer.casefold() == q["exactAnswer"].strip().casefold()
            earned = q["points"] if correct else 0
        elif q["type"] == "multiple":
            selected = set(answer or [])
            expected = set(q["correctOptionIndexes"])
            correct = selected == expected
            earned = q["points"] if correct else 0
            if q["scoring"] == "partial" and selected <= expected:
                earned = q["points"] * len(selected) // len(expected)
            answer = "\n".join(q["options"][index] for index in sorted(selected))
        if earned == 0 and answer and not correct:
            earned = -q.get("penalty", 0)
        details.append(
            {
                "question": q["questionText"],
                "type": q["type"],
                "answer": answer or "",
                "points": q["points"],
                "earned": earned,
                "correct": correct,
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
        max(0, sum(q["earned"] or 0 for q in details)),
        sum(q["points"] for q in details),
        dumps(details),
        iso(a["started"]),
        iso(),
    )
    return {"finished": True, "expired": expired}


def pending_attempts(db, scope="", params=()):
    # A migrated legacy orphan cannot produce a valid submission. Keep it
    # intact rather than preventing other deadlines from being finalized.
    return db.all(
        f"""SELECT a.id FROM attempts a
        JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id
        WHERE a.finished=0 AND a.deadline<=%s {scope}
        ORDER BY a.id LIMIT 100""",
        now(),
        *params,
    )


def expire_visible(db, user, exam_id=None):
    # Serverless instances do not have a continuously running expiry worker.
    # Reconcile deadlines whenever an authorized user views relevant records.
    scope = " AND e.owner_id=%s" if user["role"] == "teacher" else " AND a.user_id=%s"
    params = [user["id"]]
    if exam_id is not None:
        scope += " AND a.exam_id=%s"
        params.append(exam_id)
    for row in pending_attempts(db, scope, params):
        write(db, row["id"])


def expire():
    with engine.connect() as conn:
        pending = pending_attempts(Database(conn))
    for row in pending:
        with engine.begin() as conn:
            write(Database(conn), row["id"])
    return len(pending)


@router.post("/attempts/{key}/{action}")
def update(
    key: str, action: Literal["submit", "save"], data: Answers, user: Student, db: DB
):
    return write(
        db, key, user, data.answers, action == "submit", data.reviewFlags, data.revision
    )


def visibility(user):
    return (
        ("e.owner_id=%s", user["id"])
        if user["role"] == "teacher"
        else ("candidate_email=%s", user["email"])
    )


@router.get("/submissions")
def results(user: User, db: DB):
    expire_visible(db, user)
    scope, value = visibility(user)
    return db.all(
        f"""SELECT s.id,exam_title title,e.kind,candidate_name name,candidate_email email,status,score,max_score maximum,submitted_at submittedAt,feedback,e.pass_percent passPercent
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
        if q["type"] in ("mcq", "multiple", "exact"):
            check(p == q["earned"])
        else:
            check(0 <= p <= q["points"])
        q["earned"] = p
    db.run(
        "UPDATE submissions SET answers=%s,score=%s,feedback=%s,status='Graded' WHERE id=%s",
        dumps(answers),
        max(0, sum(data.points)),
        data.feedback.strip(),
        key,
    )
