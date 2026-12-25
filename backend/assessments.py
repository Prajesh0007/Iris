import math
import re
import time
from base64 import b64encode
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from itertools import combinations
from json import dumps
from random import shuffle
from statistics import median
from typing import Annotated, Literal

import bcrypt
from fastapi import APIRouter
from pydantic import AwareDatetime, Field, StrictInt, model_validator

import features
from auth import Email, Student, Teacher, User, auth_limit
from files import decode, image_type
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
from notifications import ids_by_email, send, send_grouped, student_ids

router = APIRouter()


def now():
    return time.time_ns() // 1000000


class CodeTest(Model):
    input: str = Field(default="", max_length=4000)
    output: str = Field(max_length=4000)
    hidden: bool = False


class GuidePart(Model):
    name: Title
    points: StrictInt = Field(ge=1, le=100)


class Pair(Model):
    left: Title
    right: Title


# Marked by Iris. Written and code answers wait for a teacher.
AUTOMATIC = ("mcq", "multiple", "exact", "number", "matching", "ordering")


class Question(Model):
    type: Literal["mcq", "multiple", "exact", "number", "matching", "ordering", "written", "coding"]
    questionText: str = Field(min_length=1, max_length=5000)
    points: StrictInt = Field(ge=1, le=100)
    options: list[Title] | None = Field(default=None, min_length=2, max_length=6)
    correctOptionIndex: StrictInt | None = None
    correctOptionIndexes: list[StrictInt] | None = Field(
        default=None, min_length=2, max_length=6
    )

    exactAnswer: Title | None = None
    numberAnswer: float | None = Field(default=None, ge=-1e15, le=1e15)
    # How far from the answer still counts as right.
    tolerance: float = Field(default=0, ge=0, le=1e15)
    pairs: list[Pair] | None = Field(default=None, min_length=2, max_length=8)
    # In the right order. Students see them mixed.
    items: list[Title] | None = Field(default=None, min_length=2, max_length=8)
    # A data address. The builder redraws pictures small enough for this.
    image: str | None = Field(default=None, max_length=700_000)
    difficulty: Literal["foundation", "intermediate", "advanced"] = "foundation"
    category: str = Field(default="", max_length=120)
    scoring: Literal["exact", "partial"] = "exact"
    penalty: StrictInt = Field(default=0, ge=0, le=100)
    # Code questions only. Without a language the answer is plain text, as in older exams.
    language: Literal["python", "javascript", "java", "cpp", "c"] | None = None
    starter: str = Field(default="", max_length=12000)
    tests: list[CodeTest] = Field(default=[], max_length=20)
    # What the marks are for, such as "Method 3, Answer 2".
    guide: list[GuidePart] = Field(default=[], max_length=10)

    @model_validator(mode="after")
    def validate_options(self):
        if (self.type != "coding" or not self.language) and (self.language or self.starter or self.tests):
            raise ValueError("Only code questions with a language can have starter code or tests.")
        if self.guide and (self.type not in ("written", "coding") or sum(part.points for part in self.guide) != self.points):
            raise ValueError("A marking guide is for written and code questions, and its parts must add up to the question's points.")
        if not self.questionText.strip():
            raise ValueError("Provide a prompt")
        if (self.type == "exact") != (self.exactAnswer is not None):
            raise ValueError("Provide an exact answer for short-answer questions.")
        if (self.type == "number") != (self.numberAnswer is not None) or (self.tolerance and self.type != "number"):
            raise ValueError("Provide a number, and a margin only for number questions.")
        if (self.type == "matching") != (self.pairs is not None) or (self.type == "ordering") != (self.items is not None):
            raise ValueError("Provide pairs for matching questions and items for ordering questions.")
        for texts in ([p.left for p in self.pairs or []], [p.right for p in self.pairs or []], self.items or []):
            if len(texts) != len(set(texts)):
                raise ValueError("Use different text for each pair or item.")
        if self.image and not image_type(decode(self.image)):
            raise ValueError("Choose a picture.")
        if self.scoring == "partial" and self.type not in ("multiple", "matching", "ordering"):
            raise ValueError(
                "Partial scoring applies only to multiple-answer, matching and ordering questions."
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
    # Give each student this many of the questions, chosen at random.
    drawCount: StrictInt | None = Field(default=None, ge=1, le=49)
    publicationState: Literal["draft", "published"] = "published"
    shuffleQuestions: bool = False
    passPercent: StrictInt = Field(default=60, ge=0, le=100)
    closesAt: AwareDatetime | None = None
    holdResults: bool = False
    trackFocus: bool = False
    # Taken as often as a student likes, marked at once, and never part of a grade.
    practice: bool = False
    # None keeps the current code when editing. An empty string removes it.
    accessCode: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def validate_window(self):
        if self.closesAt and self.startTime and self.closesAt <= self.startTime:
            raise ValueError("The closing time must be after the opening time.")
        if self.drawCount and self.drawCount >= len(self.questions):
            raise ValueError("Write more questions than each student gets.")
        if self.drawCount and len({question.points for question in self.questions}) > 1:
            raise ValueError("Give every question the same points, so each student's paper is worth the same.")
        if self.practice and (self.kind != "exam" or self.holdResults or self.trackFocus or self.accessCode):
            raise ValueError("A practice test can't have an access code, hidden scores or page tracking.")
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
    if data.closesAt or data.holdResults or data.trackFocus or data.practice or data.drawCount or code:
        features.require(db)
    if not features.ready(db):
        return
    db.run("DELETE FROM exam_draws WHERE exam_id=%s", exam_id)
    if data.drawCount:
        db.run("INSERT INTO exam_draws(exam_id,amount) VALUES(%s,%s)", exam_id, data.drawCount)
    if data.practice:
        db.run("INSERT IGNORE INTO practice_papers(exam_id) VALUES(%s)", exam_id)
    else:
        db.run("DELETE FROM practice_papers WHERE exam_id=%s", exam_id)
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
    details = [data.subject, "practise as often as you like" if data.practice else f"{data.durationMinutes} minutes"]
    if data.startTime and data.startTime > datetime.now(UTC):
        details.append("scheduled")
    send(db, student_ids(db, data.classId), "assessment", f"New {'practice test' if data.practice else data.kind}: {data.title}", " · ".join(details), page)


def validate_class(db, class_id):
    if class_id:
        check(
            db.one("SELECT id FROM classes WHERE id=%s", class_id), 400, "Unknown class"
        )


def own_key(q):
    """The answer to a number, matching or ordering question, as it is stored."""
    fields = {"number": ("numberAnswer", "tolerance"), "matching": ("pairs",), "ordering": ("items",)}
    return {field: q[field] for field in fields.get(q["type"], ())}


def mixed(q):
    """What the student picks from, in an order that depends on the texts and never on the right answer."""
    texts = [pair["right"] for pair in q["pairs"]] if q["type"] == "matching" else q["items"]
    return sorted(texts, key=lambda text: sha256((q["id"] + text).encode()).digest())


def drawn(questions, key, amount):
    """One attempt's own set. The same attempt always gets the same questions, so nothing has to be stored."""
    if not amount:
        return questions
    chosen = sorted((q["id"] for q in questions), key=lambda question: sha256((key + "draw" + question).encode()).digest())[:amount]
    return [q for q in questions if q["id"] in chosen]


def draw_count(db, exam_id):
    row = features.ready(db) and db.one("SELECT amount FROM exam_draws WHERE exam_id=%s", exam_id)
    return row["amount"] if row else None


def save_questions(db, exam_id, questions):
    rows, options, keys, correct, code, guides, extras = [], [], [], [], [], [], []
    if any(q.language or q.guide or q.image or q.type in ("number", "matching", "ordering") for q in questions):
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
        if question.guide:
            guides.append((key, dumps([part.model_dump() for part in question.guide])))
        if question.image or question.type in ("number", "matching", "ordering"):
            extras.append((key, decode(question.image) if question.image else None, dumps(own_key(question.model_dump()))))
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
        ("INSERT INTO question_guides(question_id,parts) VALUES(%s,%s)", guides),
        ("INSERT INTO question_extras(question_id,image,answer_key) VALUES(%s,%s,%s)", extras),
    ):
        if values:
            db.conn.exec_driver_sql(sql, values)


def read_questions(db, exam, pictures=False):
    """Pictures are only read when someone will see them, because answers are saved every few seconds."""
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
    guides = {
        row["question_id"]: parse(row["parts"])
        for row in db.all(
            "SELECT g.question_id,g.parts FROM question_guides g JOIN assessment_questions q ON q.id=g.question_id WHERE q.exam_id=%s",
            exam["id"],
        )
    } if any(row["type"] in ("written", "coding") for row in rows) and features.ready(db) else {}
    extras = {
        row["question_id"]: row
        for row in db.all(
            f"""SELECT x.question_id,x.answer_key,{"x.image" if pictures else "NULL image"} FROM question_extras x
            JOIN assessment_questions q ON q.id=x.question_id WHERE q.exam_id=%s""",
            exam["id"],
        )
    } if features.ready(db) else {}
    for row in rows:
        if row["id"] in extras:
            row.update(parse(extras[row["id"]]["answer_key"]))
            image = extras[row["id"]]["image"]
            if image:
                row["image"] = f"data:{image_type(image)};base64,{b64encode(image).decode()}"
        if row["id"] in guides:
            row["guide"] = guides[row["id"]]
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


def exam_scope(db, user):
    """Papers this teacher may manage: their own, and those a colleague wrote for a class they share."""
    if not features.ready(db):
        return "e.owner_id=%s", (user["id"],)
    return (
        """(e.owner_id=%s OR EXISTS(SELECT 1 FROM exams_class_targets t
        JOIN class_teachers mine ON mine.class_id=t.class_id AND mine.user_id=%s
        JOIN class_teachers theirs ON theirs.class_id=t.class_id AND theirs.user_id=e.owner_id WHERE t.record_id=e.id))""",
        (user["id"], user["id"]),
    )


def owned_exam(db, key, user, lock=False, archived=False):
    scope, params = exam_scope(db, user)
    query = f"SELECT e.* FROM exams e WHERE e.id=%s AND {scope}" + ("" if archived else " AND e.archived=0")
    row = db.one(query + (" FOR UPDATE" if lock else ""), key, *params)
    check(row, 404)
    return row


def is_practice(db, key):
    return bool(features.ready(db) and db.one("SELECT 1 FROM practice_papers WHERE exam_id=%s", key))


def exam_detail(db, row):
    policy = read_policy(db, row["id"])
    return {
        "closesAt": policy["closes_at"],
        "holdResults": bool(policy["held"]),
        "released": bool(policy["released_at"]),
        "trackFocus": bool(policy["watch_focus"]),
        "practice": is_practice(db, row["id"]),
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
        "questions": read_questions(db, row, True),
        "drawCount": draw_count(db, row["id"]),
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


PAGE = 30


@router.get("/exams")
def catalog(user: User, db: DB, older: int | None = None, search: str = ""):
    """Everything current and the latest of what is over. Older papers are asked for page by page or by name."""
    check((older is None or 0 <= older <= 100000) and len(search) <= 200, 400, "Invalid page.")
    expire_visible(db, user)
    teacher = user["role"] == "teacher"
    policies = features.ready(db)
    extra, join, before = "NULL closesAt,0 needsCode,0 trackFocus,0 resultsHeld,0 practice,0 tries,NULL best,0 extraMinutes", "", ()
    if policies:
        # A student sees their own closing time when they were given longer.
        extra = """CASE WHEN w.open_until>p.closes_at THEN w.open_until ELSE p.closes_at END closesAt,
        p.access_hash IS NOT NULL needsCode,COALESCE(p.watch_focus,0) trackFocus,
        COALESCE(p.held AND p.released_at IS NULL,0) resultsHeld,x.exam_id IS NOT NULL practice,
        (SELECT COUNT(*) FROM practice_results r WHERE r.exam_id=e.id AND r.user_id=%s) tries,
        (SELECT ROUND(MAX(r.score*100/r.maximum)) FROM practice_results r WHERE r.exam_id=e.id AND r.user_id=%s) best,
        COALESCE(w.extra_minutes,0) extraMinutes"""
        join = """LEFT JOIN exam_policies p ON p.exam_id=e.id LEFT JOIN practice_papers x ON x.exam_id=e.id
        LEFT JOIN exam_allowances w ON w.exam_id=e.id AND w.user_id=%s"""
        before = (user["id"],) * 2
    if teacher:
        # Who is writing now and who has finished, for the teacher's overview.
        extra += """,(SELECT COUNT(*) FROM attempts n WHERE n.exam_id=e.id AND n.finished=0) writing,
        (SELECT COUNT(*) FROM attempts n WHERE n.exam_id=e.id AND n.finished=1 AND n.user_id IS NOT NULL) handedIn"""
    teaching, params = exam_scope(db, user) if teacher else ("", (user["email"],))
    scope = (
        teaching
        if teacher
        else """owner_id IS NOT NULL AND publication_state='published' AND (e.target_classes IS NOT NULL AND (NOT EXISTS(SELECT 1 FROM exams_class_targets t WHERE t.record_id=e.id) OR EXISTS(
    SELECT 1 FROM exams_class_targets t JOIN class_members m ON m.class_id=t.class_id WHERE t.record_id=e.id AND m.email=%s)))"""
    )
    # Over: finished by this student, closed, or for a teacher published months ago with nobody still writing.
    closed = "COALESCE(" + ("GREATEST(p.closes_at,COALESCE(w.open_until,0))" if not teacher else "p.closes_at") + f"<{now()},0)" if policies else "0"
    over = (
        f"""publication_state='published' AND NOT EXISTS(SELECT 1 FROM attempts n WHERE n.exam_id=e.id AND n.finished=0)
        AND ({closed} OR e.created_at<'{(datetime.now(UTC) - timedelta(days=120)).isoformat()}')"""
        if teacher else f"(COALESCE(a.finished,0)=1 OR (a.id IS NULL AND {closed}))"
    )
    tail, page = "", ()
    if search:
        tail, page = "LIMIT 60", ()
        term = "%" + search.lower().replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
        scope, params = scope + " AND (LOWER(title) LIKE %s ESCAPE '!' OR LOWER(subject) LIKE %s ESCAPE '!')", (*params, term, term)
    elif older is not None:
        scope, tail, page = f"{scope} AND {over}", "LIMIT %s OFFSET %s", (PAGE, older)
    rows = [] if older is None and not search else None
    query = f"""SELECT e.id,title,subject,description,kind,e.owner_id=%s mine,duration_minutes durationMinutes,start_time startTime,author,e.publication_state publicationState,COALESCE(JSON_LENGTH(questions),(SELECT COUNT(*) FROM assessment_questions q WHERE q.exam_id=e.id)) count,a.deadline,a.finished,{extra}
    FROM exams e LEFT JOIN attempts a ON a.exam_id=e.id AND a.user_id=%s {join}
    WHERE (archived=0 OR a.finished=0) AND {scope} """
    values = (user["id"], *before, user["id"], *before[:1], *params)
    if rows is None:
        rows = db.all(query + "ORDER BY created_at DESC,e.id " + tail, *values, *page)
    else:
        rows = db.all(query + f"AND NOT ({over}) ORDER BY created_at DESC,e.id", *values)
        rows += db.all(query + f"AND {over} ORDER BY created_at DESC,e.id LIMIT {PAGE}", *values)
    for row in rows:
        row["best"] = None if row["best"] is None else int(row["best"])
    return rows


@router.get("/exams/{key}")
def preview(key: str, user: Teacher, db: DB):
    # An archived paper can still be read, but not changed.
    return exam_detail(db, owned_exam(db, key, user, archived=True))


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
    scope, params = exam_scope(db, user)
    return db.all(
        f"""SELECT u.name,u.email,a.deadline,JSON_LENGTH(a.answers) saved,a.finished,{extra} FROM attempts a
    JOIN users u ON u.id=a.user_id JOIN exams e ON e.id=a.exam_id {join}
    WHERE {scope} AND a.exam_id=%s ORDER BY a.finished,a.started""",
        *params,
        key,
    )


def open_exam(db, key, user, lock=""):
    """A published paper this student is allowed to open now."""
    exam = db.one(
        """SELECT id,title,questions,duration_minutes,start_time,target_classes,shuffle_questions FROM exams WHERE id=%s AND owner_id IS NOT NULL AND publication_state='published'
    AND (archived=0 OR EXISTS (SELECT 1 FROM attempts a WHERE a.exam_id=exams.id AND a.user_id=%s AND a.finished=0))""" + lock,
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
    return exam


def read_allowance(db, exam_id, user_id):
    row = features.ready(db) and db.one(
        "SELECT extra_minutes,open_until FROM exam_allowances WHERE exam_id=%s AND user_id=%s", exam_id, user_id
    )
    return row or {"extra_minutes": 0, "open_until": None}


def closing(policy, allowance):
    """When this student can no longer start. None means it never closes."""
    return policy["closes_at"] and max(policy["closes_at"], allowance["open_until"] or 0)


def deadline_for(exam, policy, allowance, started):
    extra = allowance["extra_minutes"] * 60000
    deadline = started + exam["duration_minutes"] * 60000 + extra
    # Extra time also runs past the closing time, or it would be worth nothing to most students.
    closes = closing(policy, allowance)
    return min(deadline, closes + extra) if closes else deadline


class Allowance(Model):
    email: Email
    extraMinutes: StrictInt = Field(default=0, ge=0, le=360)
    openUntil: AwareDatetime | None = None
    retake: bool = False


@router.get("/exams/{key}/allowances")
def allowances(key: str, user: Teacher, db: DB):
    features.require(db)
    owned_exam(db, key, user)
    return db.all(
        """SELECT u.name,u.email,w.extra_minutes extraMinutes,w.open_until openUntil FROM exam_allowances w
        JOIN users u ON u.id=w.user_id WHERE w.exam_id=%s ORDER BY u.name""", key,
    )


@router.post("/exams/{key}/allowances", status_code=204)
def allow(key: str, data: Allowance, user: Teacher, db: DB):
    """Give one student more time, a later closing time or another attempt."""
    features.require(db)
    exam = owned_exam(db, key, user, lock=True)
    check(not is_practice(db, key), 409, "A practice test can already be taken as often as a student likes.")
    student = ids_by_email(db, [data.email], "role='student' AND NOT suspended").get(data.email)
    check(student, 400, "Choose a student who has an active Iris account.")
    expire_visible(db, user, key)
    policy = read_policy(db, key)
    until = int(data.openUntil.timestamp() * 1000) if data.openUntil else None
    check(until is None or until > now(), 400, "Choose a time in the future.")
    allowance = {"extra_minutes": data.extraMinutes, "open_until": until}
    attempt = db.one("SELECT id,started,deadline,finished FROM attempts WHERE exam_id=%s AND user_id=%s FOR UPDATE", key, student)
    if data.retake:
        check(attempt and attempt["finished"], 409, "This student has not submitted yet, so there is nothing to take again.")
        db.run("INSERT INTO replaced_submissions(submission_id,replaced_at) VALUES(%s,UTC_TIMESTAMP())", attempt["id"])
        # The first answers stay in Results. Without an account on it, the attempt no longer blocks a new one.
        db.run("UPDATE attempts SET user_id=NULL WHERE id=%s", attempt["id"])
        attempt = None
    check(not attempt or not attempt["finished"], 409, "This student has already submitted. Let them take it again instead.")
    if attempt:
        # Time already given is never taken back during an attempt.
        db.run(
            "UPDATE attempts SET deadline=%s WHERE id=%s",
            max(attempt["deadline"], deadline_for(exam, policy, allowance, attempt["started"])), attempt["id"],
        )
    else:
        closes = closing(policy, allowance)
        check(not closes or closes > now(), 400, "This assessment has closed. Choose until when the student can start.")
    db.run(
        """INSERT INTO exam_allowances(exam_id,user_id,extra_minutes,open_until) VALUES(%s,%s,%s,%s)
        ON DUPLICATE KEY UPDATE extra_minutes=VALUES(extra_minutes),open_until=VALUES(open_until)""",
        key, student, data.extraMinutes, until,
    )
    notes = [f"You have {data.extraMinutes} extra minutes."] if data.extraMinutes else []
    if until and not attempt:
        notes.append("Start before " + data.openUntil.astimezone(UTC).strftime("%d %b %Y, %H:%M UTC."))
    send(db, [student], "assessment", ("You can take this again: " if data.retake else "Changed for you: ") + exam["title"],
         " ".join(notes), "Exams" if exam["kind"] == "exam" else "Interviews")


class Start(Model):
    accessCode: str | None = Field(default=None, max_length=40)


def for_student(q):
    return {k: q[k] for k in ("id", "type", "questionText", "points", "options", "language", "starter", "image") if k in q} | (
        {"left": [pair["left"] for pair in q["pairs"]]} if q["type"] == "matching" else {}
    ) | ({"choices": mixed(q)} if q["type"] in ("matching", "ordering") else {}) | (
        # Students see the sample tests and only how many others there are.
        {
            "tests": [test for test in q["tests"] if not test["hidden"]],
            "hiddenTests": sum(test["hidden"] for test in q["tests"]),
        } if q.get("language") else {}
    )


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
    exam = open_exam(db, key, user, " FOR UPDATE")
    check(not is_practice(db, key), 409, "This is a practice test. Refresh the page to take it.")
    started = now()
    allowance = read_allowance(db, key, user["id"])
    check(resuming or closing(policy, allowance) is None or started < closing(policy, allowance), 403, "This assessment has closed.")
    db.run(
        "INSERT INTO attempts(id,exam_id,user_id,started,deadline,answers) VALUES(%s,%s,%s,%s,%s,'{}') ON DUPLICATE KEY UPDATE id=id",
        uid(),
        key,
        user["id"],
        started,
        deadline_for(exam, policy, allowance, started),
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
    questions = [for_student(q) for q in drawn(read_questions(db, exam, True), a["id"], draw_count(db, key))]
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


@router.get("/attempts/{key}/time")
def time_left(key: str, user: Student, db: DB):
    """Asked when the timer runs out, in case the teacher has added time since."""
    row = db.one("SELECT deadline FROM attempts WHERE id=%s AND user_id=%s AND finished=0", key, user["id"])
    return {"remaining": max(0, row["deadline"] - now()) if row else 0}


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


AnswerMap = Annotated[
    dict[
        str,
        Annotated[str, Field(max_length=12000)]
        | StrictInt
        | Annotated[list[StrictInt], Field(max_length=8)],
    ],
    Field(max_length=50),
]


class Answers(Model):
    answers: AnswerMap
    reviewFlags: list[str] | None = Field(default=None, max_length=50)
    revision: StrictInt | None = Field(default=None, ge=0)


def validate_answers(questions, saved):
    check(saved.keys() <= {q["id"] for q in questions})
    for q in questions:
        answer = saved.get(q["id"])
        if q["type"] == "multiple" and answer is not None:
            check(
                isinstance(answer, list)
                and len(answer) == len(set(answer))
                and all(0 <= choice < len(q["options"]) for choice in answer),
                message="Provide distinct valid option indexes.",
            )
        elif q["type"] in ("matching", "ordering") and answer is not None:
            size = len(q.get("pairs") or q.get("items"))
            # A pair that is still open is -1. Two may share a choice while a student is deciding.
            check(
                isinstance(answer, list) and len(answer) == size and all(-1 <= choice < size for choice in answer)
                and (q["type"] == "matching" or sorted(answer) == list(range(size))),
                message="Provide one valid choice for each item.",
            )
        elif answer is not None:
            check(
                (type(answer) is int and 0 <= answer < len(q["options"]))
                if q["type"] == "mcq"
                else isinstance(answer, str)
            )


def close_enough(answer, q):
    try:
        value = float(answer)
    except ValueError:
        return False
    # The last part forgives how computers round decimals such as 0.1 + 0.2.
    return math.isfinite(value) and abs(value - q["numberAnswer"]) <= q["tolerance"] + 1e-9 * max(1, abs(q["numberAnswer"]))


def expected(q):
    """The right answer as text, for an answer key."""
    if q["type"] == "exact":
        return q["exactAnswer"]
    if q["type"] == "number":
        return f"{q['numberAnswer']:g}" + (f" (within {q['tolerance']:g})" if q["tolerance"] else "")
    if q["type"] == "matching":
        return "\n".join(f"{pair['left']} → {pair['right']}" for pair in q["pairs"])
    if q["type"] == "ordering":
        return "\n".join(f"{n}. {item}" for n, item in enumerate(q["items"], 1))
    if q["type"] in ("mcq", "multiple"):
        return "\n".join(q["options"][n] for n in q.get("correctOptionIndexes") or [q["correctOptionIndex"]])
    return None


def grade(questions, saved):
    """Mark every choice and short answer. Written and code answers wait for a teacher."""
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
        elif q["type"] == "number":
            answer = (answer or "").strip()
            correct = close_enough(answer, q)
            earned = q["points"] if correct else 0
        elif q["type"] in ("matching", "ordering"):
            choices = mixed(q)
            given = [choices[n] if n >= 0 else "" for n in answer or []]
            wanted = [pair["right"] for pair in q["pairs"]] if q["type"] == "matching" else q["items"]
            right = sum(a == b for a, b in zip(given, wanted))
            correct = right == len(wanted)
            earned = q["points"] if correct else 0
            partly = q["scoring"] == "partial" and right > 0 and not correct
            if partly:
                earned = q["points"] * right // len(wanted)
            answer = "" if not any(given) else "\n".join(
                f"{pair['left']} → {text or 'no answer'}" for pair, text in zip(q["pairs"], given)
            ) if q["type"] == "matching" else "\n".join(f"{n}. {text}" for n, text in enumerate(given, 1))
        # A partly right answer can round down to nothing, but it is not a wrong answer.
        if earned == 0 and answer and not correct and not partly:
            earned = -q.get("penalty", 0)
        details.append(
            {
                "id": q["id"],
                "question": q["questionText"],
                "type": q["type"],
                "answer": answer or "",
                "points": q["points"],
                "earned": earned,
                "correct": correct,
                **({"language": q["language"], "tests": q["tests"]} if q.get("language") else {}),
                **({"guide": q["guide"]} if q.get("guide") else {}),
            }
        )
    return details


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
    questions = drawn(read_questions(db, exam), a["id"], draw_count(db, a["exam_id"]))
    question_ids = {q["id"] for q in questions}
    validate_answers(questions, saved)
    if review_flags is not None and not expired:
        check(set(review_flags) <= question_ids)
        db.run(
            "UPDATE attempts SET review_flags=%s WHERE id=%s",
            dumps(sorted(set(review_flags))),
            key,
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
        return {"finished": False, "revision": a["answer_revision"] + 1, "remaining": a["deadline"] - now()}
    candidate = db.one("SELECT name,email FROM users WHERE id=%s", a["user_id"])
    details = grade(questions, saved)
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
    scope, params = exam_scope(db, user) if user["role"] == "teacher" else ("a.user_id=%s", (user["id"],))
    scope, params = " AND " + scope, list(params)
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


def visibility(db, user):
    return exam_scope(db, user) if user["role"] == "teacher" else ("candidate_email=%s", (user["email"],))


RESULTS = 200


@router.get("/submissions")
def results(user: User, db: DB, older: int = 0):
    """The latest results, and everything a teacher still has to mark or answer. Earlier ones come page by page."""
    check(0 <= older <= 1000000, 400, "Invalid page.")
    expire_visible(db, user)
    scope, params = visibility(db, user)
    policies = features.ready(db)
    held = "COALESCE(p.held AND p.released_at IS NULL,0) held,o.submission_id IS NOT NULL replaced" if policies else "0 held,0 replaced"
    join = "LEFT JOIN exam_policies p ON p.exam_id=e.id LEFT JOIN replaced_submissions o ON o.submission_id=s.id" if policies else ""
    if policies:
        held += ",k.message question,k.reply,k.answered_at answered"
        join += " LEFT JOIN rechecks k ON k.submission_id=s.id"
    query = f"""SELECT s.id,s.exam_id examId,exam_title title,e.kind,e.subject,candidate_name name,candidate_email email,status,score,max_score maximum,submitted_at submittedAt,feedback,e.pass_percent passPercent,{held}
    FROM submissions s JOIN exams e ON e.id=s.exam_id {join} WHERE {scope}"""
    order = " ORDER BY submitted_at DESC,s.id"
    rows = db.all(query + order + " LIMIT %s OFFSET %s", *params, RESULTS, older)
    if not older and len(rows) == RESULTS and user["role"] == "teacher":
        waiting = " AND (status='Pending review'" + (" OR (k.message IS NOT NULL AND k.answered_at IS NULL)" if policies else "") + ")"
        shown = {row["id"] for row in rows}
        rows += [row for row in db.all(query + waiting + order, *params) if row["id"] not in shown]
    for row in rows:
        asked, reply, answered = row.pop("question", None), row.pop("reply", ""), row.pop("answered", None)
        row["recheck"] = {"message": asked, "reply": reply, "answered": bool(answered)} if asked else None
        row.update(held=bool(row["held"]), replaced=bool(row["replaced"]))
        if row["held"] and user["role"] == "student":
            row.update(status="Awaiting release", score=None, feedback=None)
    return rows


@router.get("/submissions/{key}")
def detail(key: str, user: User, db: DB):
    scope, params = visibility(db, user)
    row = db.one(
        f"SELECT s.answers,s.exam_id FROM submissions s JOIN exams e ON e.id=s.exam_id WHERE s.id=%s AND {scope}",
        key,
        *params,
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
    # Marks for each part of a marking guide, in the guide's own order.
    guides: list[list[StrictInt] | None] = Field(default=[], max_length=50)
    feedback: str = Field(min_length=1, max_length=5000)


@router.post("/submissions/{key}/review", status_code=204)
def review(key: str, data: Review, user: Teacher, db: DB):
    answers = detail(key, user, db)
    check(len(answers) == len(data.points) and data.feedback.strip())
    for q, p in zip(answers, data.points):
        if q["type"] in AUTOMATIC:
            check(p == q["earned"])
        else:
            check(0 <= p <= q["points"])
        q["earned"] = p
    for q, result in zip(answers, data.checks):
        if result and q.get("language"):
            check(result.passed <= result.total)
            q["passed"], q["total"] = result.passed, result.total
    for q, marks in zip(answers, data.guides):
        if marks is not None and q.get("guide"):
            check(
                len(marks) == len(q["guide"]) and sum(marks) == q["earned"]
                and all(0 <= mark <= part["points"] for mark, part in zip(marks, q["guide"])),
                400, "The marks for each part must add up to the marks for the question.",
            )
            q["guide"] = [{**part, "earned": mark} for mark, part in zip(marks, q["guide"])]
    db.run(
        "UPDATE submissions SET answers=%s,score=%s,feedback=%s,status='Graded' WHERE id=%s",
        dumps(answers),
        max(0, sum(data.points)),
        data.feedback.strip(),
        key,
    )
    row = db.one(
        "SELECT candidate_email email,exam_id,exam_title FROM submissions WHERE id=%s", key
    )
    if row["exam_id"]:
        policy = read_policy(db, row["exam_id"])
        if not policy["held"] or policy["released_at"]:
            send(db, ids_by_email(db, [row["email"]]).values(), "result", "Feedback published: " + row["exam_title"],
                 f"{max(0, sum(data.points))} of {sum(q['points'] for q in answers)} points", "Results")


@router.post("/exams/{key}/release", status_code=204)
def release(key: str, user: Teacher, db: DB):
    """Publish held results to every student who has submitted."""
    features.require(db)
    scope, params = exam_scope(db, user)
    exam = db.one(f"SELECT e.id,e.title FROM exams e WHERE e.id=%s AND {scope} FOR UPDATE", key, *params)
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
    scope, params = exam_scope(db, user)
    exam = db.one(f"SELECT e.id,e.title,e.pass_percent FROM exams e WHERE e.id=%s AND {scope}", key, *params)
    check(exam, 404)
    expire_visible(db, user, key)
    signals = features.ready(db)
    extra = "COALESCE(g.departures,0) departures" if signals else "0 departures"
    join = "LEFT JOIN attempt_signals g ON g.attempt_id=s.id" if signals else ""
    rows = db.all(
        f"""SELECT s.candidate_name name,s.candidate_email email,s.status,s.score,s.max_score maximum,
        s.answers,s.submitted_at submittedAt,{extra} FROM submissions s {join}
        WHERE s.exam_id=%s {"AND NOT EXISTS(SELECT 1 FROM replaced_submissions o WHERE o.submission_id=s.id)" if signals else ""}
        ORDER BY s.submitted_at LIMIT 2000""",
        key,
    )
    questions = read_questions(db, db.one("SELECT id,questions FROM exams WHERE id=%s", key))
    for row in rows:
        # Older results hold every question in authoring order and no question ids.
        row["answers"] = {
            answer.get("id") or (questions[n]["id"] if n < len(questions) else n): answer
            for n, answer in enumerate(parse(row["answers"]) or [])
        }
    return exam, rows, questions


@router.get("/exams/{key}/analytics")
def analytics(key: str, user: Teacher, db: DB):
    exam, rows, paper = exam_submissions(db, key, user)
    started = db.one("SELECT COUNT(*) total FROM attempts WHERE exam_id=%s AND user_id IS NOT NULL", key)["total"]
    graded = [row for row in rows if row["status"] == "Graded" and row["maximum"]]
    scores = [row["score"] * 100 / row["maximum"] for row in graded]
    distribution = [0] * 10
    for score in scores:
        distribution[min(9, int(score // 10))] += 1
    questions = []
    for question in paper if rows else []:
        # With random questions, only some students were asked this one.
        answers = [row["answers"][question["id"]] for row in rows if question["id"] in row["answers"]]
        marked = [a for a in answers if a["earned"] is not None]
        questions.append(
            {
                "question": question["questionText"],
                "type": question["type"],
                "points": question["points"],
                "asked": len(answers),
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
    exam, rows, questions = exam_submissions(db, key, user)
    return csv_response(
        exam["title"] + " results.csv",
        ["Name", "Email", "Status", "Score", "Maximum", "Percent", "Submitted (UTC)", "Times left page"]
        + [f"Q{index + 1}" for index in range(len(questions) if rows else 0)],
        [
            [
                row["name"], row["email"], row["status"], row["score"], row["maximum"],
                percent(row["score"] or 0, row["maximum"]), row["submittedAt"], row["departures"],
                *[row["answers"].get(question["id"], {}).get("earned") for question in questions],
            ]
            for row in rows
        ],
    )


@router.get("/exams/{key}/practice")
def practise(key: str, user: Student, db: DB):
    """A fresh copy of a practice test. Nothing is stored until the answers are checked."""
    exam = open_exam(db, key, user)
    check(is_practice(db, key), 404, "This is not a practice test.")
    closes = read_policy(db, key)["closes_at"]
    check(not closes or now() < closes, 403, "This assessment has closed.")
    questions = [for_student(q) for q in drawn(read_questions(db, exam, True), uid(), draw_count(db, key))]
    if exam["shuffle_questions"]:
        shuffle(questions)
    return {"title": exam["title"], "questions": questions}


class Practice(Model):
    answers: AnswerMap
    # The questions this try was made of, when they are chosen at random.
    asked: list[str] | None = Field(default=None, min_length=1, max_length=50)


@router.post("/exams/{key}/practice")
def check_practice(key: str, data: Practice, user: Student, db: DB):
    auth_limit("practice", user["id"], 120, 3600)
    practise(key, user, db)
    questions = read_questions(db, db.one("SELECT id,questions FROM exams WHERE id=%s", key))
    if data.asked and draw_count(db, key):
        questions = [q for q in questions if q["id"] in data.asked]
    validate_answers(questions, data.answers)
    details = grade(questions, data.answers)
    for q, result in zip(questions, details):
        result["expected"] = expected(q)
        # Hidden tests stay with the teacher, who may use the question in a real exam.
        result["tests"] = [test for test in result.get("tests", []) if not test["hidden"]]
    marked = [result for result in details if result["earned"] is not None]
    score, maximum = max(0, sum(r["earned"] for r in marked)), sum(r["points"] for r in marked)
    if maximum:
        db.run(
            "INSERT INTO practice_results(id,exam_id,user_id,score,maximum,taken_at) VALUES(%s,%s,%s,%s,%s,UTC_TIMESTAMP(6))",
            uid(), key, user["id"], score, maximum,
        )
    return {"score": score, "maximum": maximum, "answers": details}


@router.get("/exams/{key}/practised")
def practised(key: str, user: Teacher, db: DB):
    """Who has used a practice test, and how they got on."""
    features.require(db)
    owned_exam(db, key, user)
    rows = db.all(
        """SELECT u.name,u.email,COUNT(*) tries,ROUND(MAX(r.score*100/r.maximum)) best,MAX(r.taken_at) latest
        FROM practice_results r JOIN users u ON u.id=r.user_id WHERE r.exam_id=%s GROUP BY u.id,u.name,u.email ORDER BY u.name""", key,
    )
    return [{**row, "best": int(row["best"]), "latest": row["latest"].isoformat() + "Z"} for row in rows]


WORD = re.compile(r"[A-Za-z_]\w*|\d+(?:\.\d+)?|\S")
COMMENTS = {"python": re.compile(r"#[^\n]*")}
C_COMMENTS = re.compile(r"//[^\n]*|/\*.*?\*/", re.DOTALL)
KEYWORDS = set(
    "if else elif for while do switch case break continue return def class function var let const int long float double char bool "
    "string void import from include using namespace public static new try except catch finally in not and or is lambda print "
    "len range input map filter sorted sort push append cin cout printf scanf console log true false null none".split()
)


def fingerprint(code, language):
    """Every run of six tokens, with names and numbers blanked so renaming variables hides nothing."""
    code = COMMENTS.get(language, C_COMMENTS).sub(" ", code)
    tokens = []
    for token in WORD.findall(code):
        word = token.lower()
        tokens.append(word if word in KEYWORDS or not (token[0].isalnum() or token[0] == "_") else "0" if token[0].isdigit() else "x")
    return {tuple(tokens[n:n + 6]) for n in range(len(tokens) - 5)}


def alike(rows, question, starter, language):
    """Pairs of answers to one question that share most of their structure."""
    given = fingerprint(starter or "", language)
    prints = []
    for row in rows:
        answer = row["answers"].get(question, {}).get("answer", "")
        marks = fingerprint(answer, language) - given
        # Very short programs look alike because there is only one way to write them.
        if len(marks) >= 20:
            prints.append((row, answer, marks))
    pairs = []
    # shortcut: compares every pair, fine for a few hundred students. Index the fingerprints beyond that.
    for (a, code_a, marks_a), (b, code_b, marks_b) in combinations(prints[:400], 2):
        share = len(marks_a & marks_b) / min(len(marks_a), len(marks_b))
        if share >= 0.7:
            pairs.append({"likeness": round(share * 100), "people": [
                {"name": a["name"], "email": a["email"], "code": code_a}, {"name": b["name"], "email": b["email"], "code": code_b},
            ]})
    return sorted(pairs, key=lambda pair: -pair["likeness"])[:30]


@router.get("/exams/{key}/similar")
def similar(key: str, user: Teacher, db: DB):
    """Code answers that look alike, for the teacher to judge. Nothing is stored and no mark changes."""
    _, rows, questions = exam_submissions(db, key, user)
    return [
        {"question": q["questionText"], "language": q["language"], "pairs": alike(rows, q["id"], q["starter"], q["language"])}
        for q in questions if q["type"] == "coding" and q.get("language")
    ]
