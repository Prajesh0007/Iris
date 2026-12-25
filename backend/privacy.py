"""A copy of your own data, and removing who you are from Iris while marks stay."""
from datetime import date, datetime
from decimal import Decimal
from json import dumps

from fastapi import APIRouter
from fastapi.responses import Response
from pydantic import Field

import features
from administration import Admin, audit
from auth import Account, auth_limit, matches
from db import DB, Model, check, parse
from notifications import send_grouped

router = APIRouter()


def plain(value):
    if isinstance(value, datetime):
        return value.isoformat() + "Z"
    return value.isoformat() if isinstance(value, date) else float(value) if isinstance(value, Decimal) else str(value)


# What each part of the download holds. The second value says how a row is tied to the person.
MINE = {
    "attendance": ("SELECT c.name class,a.date,a.period,a.status FROM attendance a LEFT JOIN classes c ON c.id=a.class_id WHERE a.student_email=%s ORDER BY a.date", "email"),
    "classes": ("SELECT c.name FROM class_members m JOIN classes c ON c.id=m.class_id WHERE m.email=%s", "email"),
    "handedIn": ("SELECT t.title assignment,s.filename,s.submitted_at,r.score,r.maximum,r.feedback FROM task_submissions s LEFT JOIN tasks t ON t.id=s.task_id LEFT JOIN work_reviews r ON r.submission_id=s.id WHERE s.student_email=%s", "email"),
    "notes": ("SELECT title,body,created_at,updated_at FROM notebook_entries WHERE user_id=%s", "id"),
    "notifications": ("SELECT title,body,created_at FROM notifications WHERE user_id=%s ORDER BY created_at", "id"),
    "leave": ("SELECT starts_on,ends_on,reason,state,note FROM leave_requests WHERE student_id=%s", "id"),
    "messages": ("SELECT body,created_at FROM discussion_posts WHERE author_id=%s", "id"),
    "practice": ("SELECT e.title,r.score,r.maximum,r.taken_at FROM practice_results r JOIN exams e ON e.id=r.exam_id WHERE r.user_id=%s", "id"),
    "papersWritten": ("SELECT title,subject,kind,created_at FROM exams WHERE owner_id=%s", "id"),
    "savedQuestions": ("SELECT subject,data FROM question_bank WHERE owner_id=%s", "id"),
}


@router.get("/account/data")
def my_data(user: Account, db: DB):
    features.require(db)
    auth_limit("my-data", user["id"], 10)
    parts = {name: db.all(query, user[field]) for name, (query, field) in MINE.items()}
    results = db.all(
        """SELECT s.exam_title title,s.status,s.score,s.max_score maximum,s.feedback,s.submitted_at,s.answers,
        COALESCE(p.held AND p.released_at IS NULL,0) held FROM submissions s LEFT JOIN exam_policies p ON p.exam_id=s.exam_id
        WHERE s.candidate_email=%s ORDER BY s.submitted_at""", user["email"],
    )
    for row in results:
        # The same rule as on the Results page: nothing the teacher is still holding, and no hidden tests.
        answers = [] if row["held"] else [{k: a.get(k) for k in ("question", "answer", "points", "earned")} for a in parse(row["answers"]) or []]
        if row.pop("held"):
            row.update(status="Awaiting release", score=None, feedback=None)
        row["answers"] = answers
    for row in parts["savedQuestions"]:
        row["data"] = parse(row["data"])
    body = {"profile": {key: user[key] for key in ("name", "email", "role")}, "results": results, **{k: v for k, v in parts.items() if v}}
    return Response(dumps(body, indent=2, ensure_ascii=False, default=plain), media_type="application/json",
                    headers={"Content-Disposition": 'attachment; filename="my-iris-data.json"'})


class Removal(Model):
    password: str = Field(default="", max_length=72)
    reason: str = Field(default="", max_length=500)


def owns_work(db, user_id):
    return any(db.one(f"SELECT 1 FROM {table} WHERE owner_id=%s LIMIT 1", user_id) for table in ("exams", "record_owners", "live_interviews"))


@router.get("/account/removal")
def removal(user: Account, db: DB):
    row = features.ready(db) and db.one("SELECT asked_at FROM removal_requests WHERE user_id=%s", user["id"])
    return {"asked": plain(row["asked_at"]) if row else None}


@router.post("/account/removal", status_code=201)
def ask(data: Removal, user: Account, db: DB):
    features.require(db)
    check(user["role"] != "admin", 409, "An administrator account can't be removed here.")
    auth_limit("removal", user["id"], 8)
    row = db.one("SELECT password_hash FROM users WHERE id=%s", user["id"])
    check(not row["password_hash"] or matches(data.password, row["password_hash"]), 403, "Your password is incorrect.")
    db.run("INSERT IGNORE INTO removal_requests(user_id,reason,asked_at) VALUES(%s,%s,UTC_TIMESTAMP())", user["id"], data.reason.strip())
    for admin in db.all("SELECT id FROM users WHERE role='admin' AND NOT suspended"):
        send_grouped(db, admin["id"], "removals", "account", lambda n: f"{n} request{'s' if n > 1 else ''} to remove an account", "Accounts")
    return {"ok": True}


@router.post("/account/removal/cancel", status_code=204)
def cancel(user: Account, db: DB):
    features.require(db)
    db.run("DELETE FROM removal_requests WHERE user_id=%s", user["id"])


@router.get("/admin/removals")
def requests(user: Admin, db: DB):
    if not features.ready(db):
        return []
    rows = db.all("SELECT u.id,u.name,u.email,u.role,r.reason,r.asked_at askedAt FROM removal_requests r JOIN users u ON u.id=r.user_id ORDER BY r.asked_at")
    return [{**row, "askedAt": plain(row["askedAt"]), "ownsWork": owns_work(db, row["id"])} for row in rows]


@router.post("/admin/removals/{key}/decline", status_code=204)
def decline(key: str, user: Admin, db: DB):
    features.require(db)
    row = db.one("SELECT u.email FROM removal_requests r JOIN users u ON u.id=r.user_id WHERE r.user_id=%s FOR UPDATE", key)
    check(row, 404, "This request is no longer waiting.")
    db.run("DELETE FROM removal_requests WHERE user_id=%s", key)
    audit(db, user, row["email"], "removal_declined")


# Personal rows that go completely, by the column that names the person.
PERSONAL = {
    "user_id": ("profile_photos", "notebook_entries", "notifications", "push_devices", "dashboard_layouts", "poll_votes", "checkin_marks",
                "saved_resources", "notice_reads", "two_step", "password_resets", "practice_results", "exam_allowances", "google_identities",
                "sessions", "class_teachers", "removal_requests"),
    "student_id": ("leave_requests", "family_links", "family_invitations"),
    "parent_id": ("family_links",),
    "author_id": ("discussion_posts", "file_comments"),
    "candidate_id": ("live_interviews",),
    "owner_id": ("question_bank", "polls"),
}


# Where a name was written down beside shared work.
CREDITS = (("exams", "author"), ("notices", "author"), ("notes", "uploaded_by"), ("tasks", "created_by"), ("work_reviews", "reviewer"), ("leave_requests", "decided_by"))


def forget_person(db, person):
    """Replace who someone was with "Former student". Marks and attendance counts stay, everything they wrote goes."""
    key, email = person["id"], person["email"]
    name, address = f"Former {person['role']}", f"removed-{key}@removed.invalid"
    for column, tables in PERSONAL.items():
        for table in tables:
            db.run(f"DELETE FROM {table} WHERE {column}=%s", key)
    for table, column in (("class_members", "email"), ("project_groups", "email"), ("exam_autosaves", "candidate_email"),
                          ("interview_sessions", "user_email"), ("teacher_invitations", "email"), ("family_invitations", "email")):
        db.run(f"DELETE FROM {table} WHERE {column}=%s", email)
    for row in db.all("SELECT id,answers FROM submissions WHERE candidate_email=%s FOR UPDATE", email):
        answers = parse(row["answers"]) or []
        for answer in answers:
            # Someone may have written their name. A choice or a number says nothing about them.
            if answer.get("type") in ("written", "coding", "exact", "number"):
                answer["answer"] = ""
        db.run("UPDATE submissions SET answers=%s,feedback=NULL,candidate_name=%s,candidate_email=%s,violations=NULL,ai_reports=NULL,screen_captures=NULL WHERE id=%s",
               dumps(answers), name, address, row["id"])
        db.run("DELETE FROM rechecks WHERE submission_id=%s", row["id"])
        # Without the attempt, a later key correction leaves this result alone, so the mark can't drop.
        db.run("DELETE FROM attempts WHERE id=%s", row["id"])
    db.run("DELETE FROM attempts WHERE user_id=%s", key)
    db.run("DELETE c FROM file_comments c JOIN task_submissions s ON s.id=c.submission_id WHERE s.student_email=%s", email)
    db.run("UPDATE work_reviews r JOIN task_submissions s ON s.id=r.submission_id SET r.feedback='' WHERE s.student_email=%s", email)
    db.run("UPDATE task_submissions SET student_name=%s,student_email=%s,filename='Removed',file_url=NULL WHERE student_email=%s", name, address, email)
    db.run("UPDATE attendance SET student_email=%s WHERE student_email=%s", address, email)
    db.run("UPDATE grades SET student_email=%s WHERE student_email=%s", address, email)
    db.run("UPDATE account_audit SET target_email=%s WHERE target_email=%s", address, email)
    # Other people's notifications and shared work may name the person. Someone else with the same name keeps theirs.
    if not db.one("SELECT 1 FROM users WHERE name=%s AND id<>%s", person["name"], key):
        term = "%" + person["name"].replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
        db.run("DELETE FROM notifications WHERE title LIKE %s ESCAPE '!' OR body LIKE %s ESCAPE '!'", term, term)
        for table, column in CREDITS:
            db.run(f"UPDATE {table} SET {column}=%s WHERE {column}=%s", name, person["name"])
    db.run("UPDATE users SET name=%s,email=%s,password_hash='',avatar_url=NULL,google_id=NULL,approved=FALSE,suspended=TRUE WHERE id=%s", name, address, key)


@router.post("/admin/removals/{key}/approve", status_code=204)
def approve(key: str, user: Admin, db: DB):
    """Permanent. Only for someone who asked, and only once their classes and papers have a new teacher."""
    features.require(db)
    person = db.one(
        "SELECT u.id,u.name,u.email,u.role FROM removal_requests r JOIN users u ON u.id=r.user_id WHERE r.user_id=%s AND u.role<>'admin' FOR UPDATE", key
    )
    check(person, 404, "This request is no longer waiting.")
    check(not owns_work(db, key), 409, "Hand over this teacher's work first, so students keep their classes and results.")
    forget_person(db, person)
    audit(db, user, f"removed-{key}@removed.invalid", "identity_removed")
