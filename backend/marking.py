"""Correcting an answer key after an exam, and students asking about a mark."""
from json import dumps

from fastapi import APIRouter
from pydantic import Field, StrictInt, ValidationError

import features
from assessments import AUTOMATIC, Pair, Question, draw_count, drawn, exam_scope, grade, owned_exam, own_key, read_policy, read_questions
from auth import Student, Teacher
from db import DB, Model, Title, check, parse
from normalization import read_attempt_answers
from notifications import ids_by_email, send, send_grouped

router = APIRouter()


class Correction(Model):
    questionId: str = Field(max_length=255)
    correctOptionIndex: StrictInt | None = None
    correctOptionIndexes: list[StrictInt] | None = None
    exactAnswer: Title | None = None
    numberAnswer: float | None = None
    tolerance: float | None = None
    pairs: list[Pair] | None = None
    items: list[Title] | None = None


@router.post("/exams/{key}/key")
def correct_key(key: str, data: Correction, user: Teacher, db: DB):
    """Change the right answer of one question and mark every submitted paper again.
    What students read stays as it was, so their answers keep their meaning."""
    exam = owned_exam(db, key, user, lock=True, archived=True)
    check(exam["questions"] is None, 409, "This older paper can't be corrected here.")
    questions = read_questions(db, exam)
    question = next((q for q in questions if q["id"] == data.questionId), None)
    check(question and question["type"] in AUTOMATIC, 404, "Question not found.")
    change = data.model_dump(exclude_none=True, exclude={"questionId"})
    fields = {
        "mcq": {"correctOptionIndex"}, "multiple": {"correctOptionIndexes"}, "exact": {"exactAnswer"},
        "number": {"numberAnswer", "tolerance"}, "matching": {"pairs"}, "ordering": {"items"},
    }[question["type"]]
    check(change and change.keys() <= fields, 400, "Choose the new right answer.")
    fixed = {**question, **change}
    try:
        Question.model_validate({name: value for name, value in fixed.items() if name != "id"})
    except ValidationError as problem:
        check(False, 400, problem.errors()[0]["msg"].removeprefix("Value error, "))
    if question["type"] == "matching":
        for side in ("left", "right"):
            check(sorted(p[side] for p in fixed["pairs"]) == sorted(p[side] for p in question["pairs"]), 400, "Use the same texts as before.")
        check([p["left"] for p in fixed["pairs"]] == [p["left"] for p in question["pairs"]], 400, "Keep the pairs in the same order.")
    if question["type"] == "ordering":
        check(sorted(fixed["items"]) == sorted(question["items"]), 400, "Use the same texts as before.")

    if question["type"] in ("mcq", "multiple"):
        indexes = [fixed["correctOptionIndex"]] if question["type"] == "mcq" else fixed["correctOptionIndexes"]
        db.run("UPDATE assessment_answer_keys SET option_indexes=%s WHERE question_id=%s", dumps(indexes), question["id"])
        db.run("DELETE FROM assessment_correct_options WHERE question_id=%s", question["id"])
        db.conn.exec_driver_sql(
            "INSERT INTO assessment_correct_options(question_id,position) VALUES(%s,%s)", [(question["id"], n) for n in indexes]
        )
    elif question["type"] == "exact":
        db.run("UPDATE assessment_answer_keys SET exact_text=%s WHERE question_id=%s", fixed["exactAnswer"], question["id"])
    else:
        db.run("UPDATE question_extras SET answer_key=%s WHERE question_id=%s", dumps(own_key(fixed)), question["id"])

    # shortcut: a paper handed in during this very second may still be marked with the old answer.
    # Saving the same correction again marks every paper once more.
    amount, changed = draw_count(db, key), []
    rows = db.all(
        """SELECT s.id,s.answers,s.score,s.candidate_email email FROM submissions s
        JOIN attempts a ON a.id=s.id WHERE s.exam_id=%s FOR UPDATE""", key,
    )
    for row in rows:
        details = parse(row["answers"]) or []
        paper = drawn(questions, row["id"], amount)
        index = next((n for n, q in enumerate(paper) if q["id"] == question["id"]), None)
        if index is None or index >= len(details):
            continue
        saved = read_attempt_answers(db, row["id"])
        details[index] = grade([fixed], {question["id"]: saved.get(question["id"])})[0]
        score = max(0, sum(q["earned"] or 0 for q in details))
        db.run("UPDATE submissions SET answers=%s,score=%s WHERE id=%s", dumps(details), score, row["id"])
        if score != row["score"]:
            changed.append(row["email"])
    policy = read_policy(db, key)
    if changed and (not policy["held"] or policy["released_at"]):
        send(db, ids_by_email(db, changed).values(), "result", "Your mark changed: " + exam["title"],
             "Your teacher corrected the answer to a question.", "Results")
    return {"checked": len(rows), "changed": len(changed)}


class Recheck(Model):
    message: str = Field(min_length=1, max_length=1000)


@router.post("/submissions/{key}/recheck", status_code=201)
def ask(key: str, data: Recheck, user: Student, db: DB):
    """A student questions a published mark, once per result."""
    features.require(db)
    row = db.one(
        """SELECT s.exam_id,s.status,e.title,e.owner_id,o.submission_id replaced FROM submissions s JOIN exams e ON e.id=s.exam_id
        LEFT JOIN replaced_submissions o ON o.submission_id=s.id WHERE s.id=%s AND s.candidate_email=%s""", key, user["email"],
    )
    check(row, 404)
    policy = read_policy(db, row["exam_id"])
    check(
        row["status"] == "Graded" and not row["replaced"] and (not policy["held"] or policy["released_at"]),
        409, "You can ask once your result is published.",
    )
    check(data.message.strip(), 400, "Say what you would like checked.")
    added = db.run(
        "INSERT IGNORE INTO rechecks(submission_id,message,asked_at) VALUES(%s,%s,UTC_TIMESTAMP())", key, data.message.strip()
    ).rowcount
    check(added, 409, "You have already asked about this result.")
    send_grouped(db, row["owner_id"], "recheck:" + row["exam_id"][:60], "review",
                 lambda n: f"{n} student{'s' if n > 1 else ''} asked for a re-check: {row['title']}", "Results")
    return {"ok": True}


@router.post("/submissions/{key}/recheck/reply", status_code=204)
def reply(key: str, data: Recheck, user: Teacher, db: DB):
    """Answer the student. Marks are changed with the usual review, before or after this."""
    features.require(db)
    scope, params = exam_scope(db, user)
    row = db.one(
        f"""SELECT s.candidate_email email,e.title,k.answered_at FROM submissions s JOIN exams e ON e.id=s.exam_id
        JOIN rechecks k ON k.submission_id=s.id WHERE s.id=%s AND {scope} FOR UPDATE""", key, *params,
    )
    check(row, 404)
    check(data.message.strip(), 400, "Write a reply.")
    db.run("UPDATE rechecks SET reply=%s,answered_at=UTC_TIMESTAMP() WHERE submission_id=%s", data.message.strip(), key)
    send(db, ids_by_email(db, [row["email"]]).values(), "result", "Your teacher answered about: " + row["title"], data.message.strip(), "Results")
