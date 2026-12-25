"""A teacher's own saved questions, kept in the same form the exam builder uses."""
from json import dumps

from fastapi import APIRouter
from pydantic import Field

import features
from assessments import Question
from auth import Teacher
from db import DB, Model, Title, check, parse, uid

router = APIRouter(prefix="/question-bank")
LIMIT = 2000


@router.get("")
def questions(user: Teacher, db: DB):
    features.require(db)
    rows = db.all("SELECT id,subject,data FROM question_bank WHERE owner_id=%s ORDER BY created_at DESC,id", user["id"])
    # Pictures are fetched with the one question that is added to a paper.
    return [{**(data := parse(row["data"])), "image": None, "hasImage": bool(data.get("image")), "id": row["id"], "subject": row["subject"]} for row in rows]


@router.get("/{key}")
def question(key: str, user: Teacher, db: DB):
    features.require(db)
    row = db.one("SELECT data FROM question_bank WHERE id=%s AND owner_id=%s", key, user["id"])
    check(row, 404, "Question not found.")
    return parse(row["data"])


class Selection(Model):
    subject: Title
    questions: list[Question] = Field(min_length=1, max_length=50)


@router.post("", status_code=201)
def save(data: Selection, user: Teacher, db: DB):
    features.require(db)
    db.one("SELECT id FROM users WHERE id=%s FOR UPDATE", user["id"])
    total = db.one("SELECT COUNT(*) total FROM question_bank WHERE owner_id=%s", user["id"])["total"]
    check(total + len(data.questions) <= LIMIT, 409, f"Your question bank holds {LIMIT} questions. Delete some to add more.")
    db.conn.exec_driver_sql(
        "INSERT INTO question_bank(id,owner_id,subject,data,created_at) VALUES(%s,%s,%s,%s,UTC_TIMESTAMP(6))",
        [(uid(), user["id"], data.subject, dumps(q.model_dump(exclude_none=True))) for q in data.questions],
    )
    return {"saved": len(data.questions)}


@router.delete("/{key}", status_code=204)
def delete(key: str, user: Teacher, db: DB):
    features.require(db)
    check(db.run("DELETE FROM question_bank WHERE id=%s AND owner_id=%s", key, user["id"]).rowcount, 404, "Question not found.")
