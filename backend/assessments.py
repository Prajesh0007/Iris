import time
from datetime import UTC, datetime
from hashlib import sha256
from json import dumps
from statistics import median
from typing import Annotated, Literal

import bcrypt
from fastapi import APIRouter
from pydantic import AwareDatetime, Field, StrictInt, model_validator

import features
from auth import Student, Teacher, User, auth_limit
from exports import csv_response
from normalization import (
    class_target_refs,
    class_targets,
    read_attempt_answers,
    read_attempt_flags,
    replace_attempt_data,
    replace_class_targets,
)
from db import DB, Database, Description, Model, Title, check, engine, iso, parse, uid
from notifications import send, send_grouped, student_ids

router = APIRouter()


def now():
    return time.time_ns() // 1000000


class CodeTest(Model):
    input: str = Field(default="", max_length=4000)
    output: str = Field(max_length=4000)
    hidden: bool = False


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
    # Code questions only. Without a language the answer is plain text, as in older exams.
    language: Literal["python", "javascript", "java", "cpp", "c"] | None = None
    starter: str = Field(default="", max_length=12000)
    tests: list[CodeTest] = Field(default=[], max_length=20)

    @model_validator(mode="after")
    def validate_options(self):
        if (self.type != "coding" or not self.language) and (self.language or self.starter or self.tests):
            raise ValueError("Only code questions with a language can have starter code or tests.")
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
    closesAt: AwareDatetime | None = None
    holdResults: bool = False
    trackFocus: bool = False
    # None keeps the current code when editing. An empty string removes it.
    accessCode: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def validate_window(self):
        if self.closesAt and self.startTime and self.closesAt <= self.startTime:
            raise ValueError("The closing time must be after the opening time.")
        return self


NO_POLICY = {"closes_at": None, "held": 0, "released_at": None, "watch_focus": 0, "access_hash": None}


def read_policy(db, exam_id):
    row = features.ready(db) and db.one(
        "SELECT closes_at,held,released_at,watch_focus,access_hash FROM exam_policies WHERE exam_id=%s", exam_id
    )
    return row or dict(NO_POLICY)


def code_bytes(code):
    """Ignore case and outer spaces. bcrypt refuses more than 72 bytes, which a
    short code in a non-Latin script can exceed, so hash to a fixed length first."""
    return sha256(code.strip().casefold().encode()).hexdigest().encode()


def save_policy(db, exam_id, data):
    code = data.accessCode.strip() if data.accessCode is not None else None
    if data.closesAt or data.holdResults or data.trackFocus or code:
        features.require(db)
    if not features.ready(db):
        return
    if data.closesAt and data.publicationState == "published":
        check(data.closesAt > datetime.now(UTC), 400, "Choose a closing time in the future.")
    current = read_policy(db, exam_id)["access_hash"]
    # A short classroom code is throttled per student, so a light hash keeps
    # a whole class starting together from queueing on password hashing.
    hashed = current if code is None else (
        bcrypt.hashpw(code_bytes(code), bcrypt.gensalt(6)).decode() if code else None
    )
    db.run(
        """INSERT INTO exam_policies(exam_id,closes_at,held,watch_focus,access_hash) VALUES(%s,%s,%s,%s,%s)
        ON DUPLICATE KEY UPDATE closes_at=VALUES(closes_at),held=VALUES(held),
          watch_focus=VALUES(watch_focus),access_hash=VALUES(access_hash),released_at=NULL""",
        exam_id,
        int(data.closesAt.timestamp() * 1000) if data.closesAt else None,
        data.holdResults,
        data.trackFocus,
        hashed,
    )


def announce(db, exam_id, data):
    page = "Exams" if data.kind == "exam" else "Interviews"
    details = [data.subject, f"{data.durationMinutes} minutes"]
    if data.startTime and data.startTime > datetime.now(UTC):
        details.append("scheduled")
    send(db, student_ids(db, data.classId), "assessment", f"New {data.kind}: {data.title}", " · ".join(details), page)


def validate_class(db, class_id):
    if class_id:
        check(
            db.one("SELECT id FROM classes WHERE id=%s", class_id), 400, "Unknown class"
        )


def save_questions(db, exam_id, questions):
    rows, options, keys, correct, code = [], [], [], [], []
    if any(question.language for question in questions):
        features.require(db)
    for position, question in enumerate(questions):
        key = uid()
        rows.append(
            (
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
        )
        options += [(key, index, label) for index, label in enumerate(question.options or [])]
        if question.language:
            code.append((key, question.language, question.starter, dumps([test.model_dump() for test in question.tests])))
        if question.type in ("mcq", "multiple", "exact"):
            indexes = (
                [question.correctOptionIndex]
                if question.type == "mcq"
                else question.correctOptionIndexes
            )
            keys.append((key, dumps(indexes), question.exactAnswer))
            correct += [(key, index) for index in indexes or []]
    # One statement per table instead of one per question and option.
    for sql, values in (
        (
            """INSERT INTO assessment_questions
            (id,exam_id,position,response_type,prompt,points,difficulty,category,scoring,penalty)
            VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            rows,
        ),
        ("INSERT INTO assessment_options(question_id,position,label) VALUES(%s,%s,%s)", options),
        ("INSERT INTO assessment_answer_keys(question_id,option_indexes,exact_text) VALUES(%s,%s,%s)", keys),
        ("INSERT INTO assessment_correct_options(question_id,position) VALUES(%s,%s)", correct),
        ("INSERT INTO question_code(question_id,language,starter,tests) VALUES(%s,%s,%s,%s)", code),
    ):
        if values:
            db.conn.exec_driver_sql(sql, values)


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
    code = {
        row["question_id"]: row
        for row in db.all(
            """SELECT c.question_id,c.language,c.starter,c.tests FROM question_code c
            JOIN assessment_questions q ON q.id=c.question_id WHERE q.exam_id=%s""",
            exam["id"],
        )
    } if any(row["type"] == "coding" for row in rows) and features.ready(db) else {}
    for row in rows:
        if row["id"] in code:
            extra = code[row["id"]]
            row.update(language=extra["language"], starter=extra["starter"], tests=parse(extra["tests"]))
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
    save_policy(db, key, data)
    if data.publicationState == "published":
        announce(db, key, data)
    return {"id": key}


def owned_exam(db, key, user, lock=False):
    query = "SELECT * FROM exams WHERE id=%s AND owner_id=%s AND archived=0"
    row = db.one(query + (" FOR UPDATE" if lock else ""), key, user["id"])
    check(row, 404)
    return row


def exam_detail(db, row):
    policy = read_policy(db, row["id"])
    return {
        "closesAt": policy["closes_at"],
        "holdResults": bool(policy["held"]),
        "released": bool(policy["released_at"]),
        "trackFocus": bool(policy["watch_focus"]),
        "hasAccessCode": bool(policy["access_hash"]),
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
    previous = owned_exam(db, key, user, lock=True)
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
    save_policy(db, key, data)
    if data.publicationState == "published" and previous["publication_state"] == "draft":
        announce(db, key, data)
    return {"id": key}


@router.post("/exams/{key}/duplicate", status_code=201)
def duplicate(key: str, user: Teacher, db: DB):
    detail = exam_detail(db, owned_exam(db, key, user, lock=True))
    classes = detail.pop("classes") or []
    # A copy starts without the original dates, release state or access code.
    for field in ("editable", "released", "hasAccessCode"):
        detail.pop(field)
    detail.update(
        closesAt=None,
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
    policies = features.ready(db)
    extra = (
        """p.closes_at closesAt,p.access_hash IS NOT NULL needsCode,COALESCE(p.watch_focus,0) trackFocus,
        COALESCE(p.held AND p.released_at IS NULL,0) resultsHeld"""
        if policies
        else "NULL closesAt,0 needsCode,0 trackFocus,0 resultsHeld"
    )
    join = "LEFT JOIN exam_policies p ON p.exam_id=e.id" if policies else ""
    scope = (
        "owner_id=%s"
        if teacher
        else """owner_id IS NOT NULL AND publication_state='published' AND (e.target_classes IS NOT NULL AND (NOT EXISTS(SELECT 1 FROM exams_class_targets t WHERE t.record_id=e.id) OR EXISTS(
    SELECT 1 FROM exams_class_targets t JOIN class_members m ON m.class_id=t.class_id WHERE t.record_id=e.id AND m.email=%s)))"""
    )
    return db.all(
        f"""SELECT e.id,title,subject,description,kind,duration_minutes durationMinutes,start_time startTime,author,e.publication_state publicationState,COALESCE(JSON_LENGTH(questions),(SELECT COUNT(*) FROM assessment_questions q WHERE q.exam_id=e.id)) count,a.deadline,a.finished,{extra}
    FROM exams e LEFT JOIN attempts a ON a.exam_id=e.id AND a.user_id=%s {join}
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
    signals = features.ready(db)
    extra = "COALESCE(s.departures,0) departures,COALESCE(s.away_seconds,0) awaySeconds" if signals else "0 departures,0 awaySeconds"
    join = "LEFT JOIN attempt_signals s ON s.attempt_id=a.id" if signals else ""
    return db.all(
        f"""SELECT u.name,u.email,a.deadline,JSON_LENGTH(a.answers) saved,a.finished,{extra} FROM attempts a
    JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id {join}
    WHERE e.owner_id=%s AND a.exam_id=%s ORDER BY a.finished,a.started""",
        user["id"],
        key,
    )


class Start(Model):
    accessCode: str | None = Field(default=None, max_length=40)


@router.post("/exams/{key}/start")
def start(key: str, data: Start, user: Student, db: DB):
    policy = read_policy(db, key)
    resuming = db.one("SELECT id FROM attempts WHERE user_id=%s AND exam_id=%s", user["id"], key)
    if policy["access_hash"] and not resuming:
        # Verified before the exam row is locked so hashing never holds the lock.
        auth_limit("access-code", user["id"] + key, 10)
        check(
            data.accessCode
            and bcrypt.checkpw(code_bytes(data.accessCode), policy["access_hash"].encode()),
            403,
            "Enter the access code from your teacher.",
        )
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
    closes = policy["closes_at"]
    check(resuming or not closes or started < closes, 403, "This assessment has closed.")
    deadline = started + exam["duration_minutes"] * 60000
    db.run(
        "INSERT INTO attempts(id,exam_id,user_id,started,deadline,answers) VALUES(%s,%s,%s,%s,%s,'{}') ON DUPLICATE KEY UPDATE id=id",
        uid(),
        key,
        user["id"],
        started,
        min(deadline, closes) if closes else deadline,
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
        {k: q[k] for k in ("id", "type", "questionText", "points", "options", "language", "starter") if k in q}
        # Students see the sample tests and only how many others there are.
        | ({
            "tests": [test for test in q["tests"] if not test["hidden"]],
            "hiddenTests": sum(test["hidden"] for test in q["tests"]),
        } if q.get("language") else {})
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
        "trackFocus": bool(policy["watch_focus"]),
    }


class Departure(Model):
    seconds: StrictInt = Field(ge=0, le=21600)
    # The page reports leaving at once, then the time away if the student comes back.
    returned: bool = False


@router.post("/attempts/{key}/departure", status_code=204)
def departure(key: str, data: Departure, user: Student, db: DB):
    """Record that the student left the exam page. This informs the teacher and
    never changes a score or ends an attempt."""
    features.require(db)
    check(
        db.one(
            """SELECT a.id FROM attempts a JOIN exam_policies p ON p.exam_id=a.exam_id
            WHERE a.id=%s AND a.user_id=%s AND a.finished=0 AND p.watch_focus""",
            key,
            user["id"],
        ),
        404,
    )
    db.run(
        """INSERT INTO attempt_signals(attempt_id,departures,away_seconds) VALUES(%s,1,%s)
        ON DUPLICATE KEY UPDATE departures=LEAST(departures+%s,9999),
          away_seconds=LEAST(away_seconds+VALUES(away_seconds),86400)""",
        key,
        data.seconds,
        0 if data.returned else 1,
    )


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
    exam = db.one("SELECT id,questions,title,kind,owner_id FROM exams WHERE id=%s", a["exam_id"])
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
        partly = False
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
            partly = q["scoring"] == "partial" and bool(selected) and selected <= expected
            if partly:
                earned = q["points"] * len(selected) // len(expected)
            answer = "\n".join(q["options"][index] for index in sorted(selected))
        # A partly right answer can round down to nothing, but it is not a wrong answer.
        if earned == 0 and answer and not correct and not partly:
            earned = -q.get("penalty", 0)
        details.append(
            {
                "question": q["questionText"],
                "type": q["type"],
                "answer": answer or "",
                "points": q["points"],
                "earned": earned,
                "correct": correct,
                **({"language": q["language"], "tests": q["tests"]} if q.get("language") else {}),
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
    if status == "Pending review":
        send_grouped(
            db, exam["owner_id"], "review:" + a["exam_id"][:70], "review",
            lambda n: f"{n} response{'s' if n > 1 else ''} to review: {exam['title']}", "Results",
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
    policies = features.ready(db)
    held = "COALESCE(p.held AND p.released_at IS NULL,0)" if policies else "0"
    join = "LEFT JOIN exam_policies p ON p.exam_id=e.id" if policies else ""
    rows = db.all(
        f"""SELECT s.id,s.exam_id examId,exam_title title,e.kind,e.subject,candidate_name name,candidate_email email,status,score,max_score maximum,submitted_at submittedAt,feedback,e.pass_percent passPercent,{held} held
    FROM submissions s JOIN exams e ON e.id=s.exam_id {join} WHERE {scope} ORDER BY submitted_at DESC""",
        value,
    )
    for row in rows:
        row["held"] = bool(row["held"])
        if row["held"] and user["role"] == "student":
            row.update(status="Awaiting release", score=None, feedback=None)
    return rows


@router.get("/submissions/{key}")
def detail(key: str, user: User, db: DB):
    scope, value = visibility(user)
    row = db.one(
        f"SELECT s.answers,s.exam_id FROM submissions s JOIN exams e ON e.id=s.exam_id WHERE s.id=%s AND {scope}",
        key,
        value,
    )
    check(row, 404)
    answers = parse(row["answers"])
    if user["role"] == "student":
        policy = read_policy(db, row["exam_id"])
        check(not policy["held"] or policy["released_at"], 403, "Your teacher has not released these results yet.")
        for answer in answers:
            # Hidden tests may be used again, so they stay with the teacher.
            answer.pop("tests", None)
    return answers


class Checks(Model):
    passed: StrictInt = Field(ge=0, le=20)
    total: StrictInt = Field(ge=1, le=20)


class Review(Model):
    points: list[StrictInt]
    # Test results from the teacher's own run, shown to the student with the marks.
    checks: list[Checks | None] = Field(default=[], max_length=50)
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
    for q, result in zip(answers, data.checks):
        if result and q.get("language"):
            check(result.passed <= result.total)
            q["passed"], q["total"] = result.passed, result.total
    db.run(
        "UPDATE submissions SET answers=%s,score=%s,feedback=%s,status='Graded' WHERE id=%s",
        dumps(answers),
        max(0, sum(data.points)),
        data.feedback.strip(),
        key,
    )
    row = db.one(
        "SELECT a.user_id,a.exam_id,s.exam_title FROM submissions s JOIN attempts a ON a.id=s.id WHERE s.id=%s", key
    )
    if row:
        policy = read_policy(db, row["exam_id"])
        if not policy["held"] or policy["released_at"]:
            send(db, [row["user_id"]], "result", "Feedback published: " + row["exam_title"],
                 f"{max(0, sum(data.points))} of {sum(q['points'] for q in answers)} points", "Results")


@router.post("/exams/{key}/release", status_code=204)
def release(key: str, user: Teacher, db: DB):
    """Publish held results to every student who has submitted."""
    features.require(db)
    exam = db.one("SELECT id,title FROM exams WHERE id=%s AND owner_id=%s FOR UPDATE", key, user["id"])
    check(exam, 404)
    changed = db.run(
        "UPDATE exam_policies SET released_at=UTC_TIMESTAMP() WHERE exam_id=%s AND held AND released_at IS NULL", key
    ).rowcount
    check(changed, 409, "These results are already visible to students.")
    users = [row["user_id"] for row in db.all(
        "SELECT user_id FROM attempts WHERE exam_id=%s AND finished=1 AND user_id IS NOT NULL", key
    )]
    send(db, users, "result", "Results released: " + exam["title"], "Open Results to see your score.", "Results")


def percent(part, whole):
    return round(part * 100 / whole, 1) if whole else None


def exam_submissions(db, key, user):
    exam = db.one("SELECT id,title,pass_percent FROM exams WHERE id=%s AND owner_id=%s", key, user["id"])
    check(exam, 404)
    expire_visible(db, user, key)
    signals = features.ready(db)
    extra = "COALESCE(g.departures,0) departures" if signals else "0 departures"
    join = "LEFT JOIN attempt_signals g ON g.attempt_id=s.id" if signals else ""
    rows = db.all(
        f"""SELECT s.candidate_name name,s.candidate_email email,s.status,s.score,s.max_score maximum,
        s.answers,s.submitted_at submittedAt,{extra} FROM submissions s {join}
        WHERE s.exam_id=%s ORDER BY s.submitted_at LIMIT 2000""",
        key,
    )
    for row in rows:
        row["answers"] = parse(row["answers"]) or []
    return exam, rows


@router.get("/exams/{key}/analytics")
def analytics(key: str, user: Teacher, db: DB):
    exam, rows = exam_submissions(db, key, user)
    started = db.one("SELECT COUNT(*) total FROM attempts WHERE exam_id=%s", key)["total"]
    graded = [row for row in rows if row["status"] == "Graded" and row["maximum"]]
    scores = [row["score"] * 100 / row["maximum"] for row in graded]
    distribution = [0] * 10
    for score in scores:
        distribution[min(9, int(score // 10))] += 1
    questions = []
    # Every submission stores the same questions in authoring order.
    for index, question in enumerate(rows[0]["answers"] if rows else []):
        answers = [row["answers"][index] for row in rows if index < len(row["answers"])]
        marked = [a for a in answers if a["earned"] is not None]
        questions.append(
            {
                "question": question["question"],
                "type": question["type"],
                "points": question["points"],
                "answered": sum(bool(a["answer"]) for a in answers),
                "marked": len(marked),
                "averagePercent": percent(sum(max(0, a["earned"]) for a in marked), question["points"] * len(marked)),
            }
        )
    return {
        "title": exam["title"],
        "passPercent": exam["pass_percent"],
        "started": started,
        "submitted": len(rows),
        "pending": len(rows) - len(graded),
        "average": round(sum(scores) / len(scores), 1) if scores else None,
        "median": round(median(scores), 1) if scores else None,
        "highest": round(max(scores), 1) if scores else None,
        "lowest": round(min(scores), 1) if scores else None,
        "passRate": percent(sum(score >= exam["pass_percent"] for score in scores), len(scores)),
        "distribution": distribution,
        "questions": questions,
        "leftPage": sum(row["departures"] > 0 for row in rows),
    }


@router.get("/exams/{key}/export")
def export(key: str, user: Teacher, db: DB):
    exam, rows = exam_submissions(db, key, user)
    count = max((len(row["answers"]) for row in rows), default=0)
    return csv_response(
        exam["title"] + " results.csv",
        ["Name", "Email", "Status", "Score", "Maximum", "Percent", "Submitted (UTC)", "Times left page"]
        + [f"Q{index + 1}" for index in range(count)],
        [
            [
                row["name"], row["email"], row["status"], row["score"], row["maximum"],
                percent(row["score"] or 0, row["maximum"]), row["submittedAt"], row["departures"],
                *[answer["earned"] for answer in row["answers"]],
            ]
            for row in rows
        ],
    )
