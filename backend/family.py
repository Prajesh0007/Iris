"""Parents and guardians. They read their own children's records and change nothing."""
import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

import assessments
import campus
import features
import gradebook
import mail
from administration import AcceptInvite, Admin, Invite, audit
from auth import Account, address, auth_limit, digest, hash_password, public, session
from db import DB, check, uid

router = APIRouter()


def parent(user: Account):
    check(user["role"] == "parent", 403, "Parent access required.")
    return user


Parent = Annotated[dict, Depends(parent)]


def child_account(db, key):
    row = db.one("SELECT id,name,email,role FROM users WHERE id=%s AND role='student'", key)
    check(row, 404, "Student not found.")
    return row


@router.get("/admin/accounts/{key}/parents")
def parents(key: str, user: Admin, db: DB):
    features.require(db)
    child_account(db, key)
    return {
        "parents": db.all("SELECT u.id,u.name,u.email FROM family_links f JOIN users u ON u.id=f.parent_id WHERE f.student_id=%s ORDER BY u.name", key),
        "invited": [row["email"] for row in db.all("SELECT email FROM family_invitations WHERE student_id=%s AND expires_at>UTC_TIMESTAMP() ORDER BY email", key)],
    }


@router.post("/admin/accounts/{key}/parents", status_code=201)
def invite_parent(key: str, data: Invite, user: Admin, db: DB):
    """A parent with an account is linked at once. Anyone else gets a link that works once, for a week."""
    features.require(db)
    child = child_account(db, key)
    existing = db.one("SELECT id,role FROM users WHERE email=%s", data.email)
    check(not existing or existing["role"] == "parent", 409, "This address already belongs to a student, teacher or administrator. Use another one.")
    audit(db, user, data.email, "parent_linked" if existing else "parent_invited")
    if existing:
        added = db.run("INSERT IGNORE INTO family_links(parent_id,student_id) VALUES(%s,%s)", existing["id"], key).rowcount
        check(added, 409, "This parent is already linked.")
        return {"linked": True}
    token = secrets.token_urlsafe(32)
    db.run("DELETE FROM family_invitations WHERE email=%s AND student_id=%s", data.email, key)
    db.run("INSERT INTO family_invitations(token_digest,email,student_id,expires_at) VALUES(%s,%s,%s,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 7 DAY))", digest(token), data.email, key)
    emailed = mail.enabled() and mail.send(
        data.email, "Follow your child on Iris",
        f"You have been invited to see {child['name']}'s attendance and results on Iris. Open this link within 7 days to create your account. It works once.",
        "family-invitation=" + token,
    )
    return {"linked": False, "token": token, "emailed": emailed}


@router.post("/admin/accounts/{key}/parents/{parent_id}/remove", status_code=204)
def unlink(key: str, parent_id: str, user: Admin, db: DB):
    features.require(db)
    row = db.one("SELECT u.email FROM family_links f JOIN users u ON u.id=f.parent_id WHERE f.student_id=%s AND f.parent_id=%s", key, parent_id)
    check(row, 404, "This parent is not linked.")
    db.run("DELETE FROM family_links WHERE student_id=%s AND parent_id=%s", key, parent_id)
    audit(db, user, row["email"], "parent_removed")


@router.post("/auth/family-invitation", status_code=201)
def accept(data: AcceptInvite, request: Request, response: Response, db: DB):
    features.require(db)
    auth_limit("family-invitation", address(request), 10)
    row = db.one("SELECT email FROM family_invitations WHERE token_digest=%s AND email=%s AND expires_at>UTC_TIMESTAMP() FOR UPDATE", digest(data.token), data.email)
    check(row, 400, "This invitation is invalid, expired or already used.")
    check(not db.one("SELECT id FROM users WHERE email=%s", data.email), 409, "This address already has an account. Ask your administrator to link it.")
    account = {"id": uid(), "name": data.name, "email": data.email, "role": "parent"}
    db.run("INSERT INTO users(id,name,email,password_hash,role,approved) VALUES(%s,%s,%s,%s,'parent',TRUE)", account["id"], data.name, data.email, hash_password(data.password, data.email, data.name))
    # A parent of two children may have been invited for both before opening either link.
    db.run("INSERT INTO family_links(parent_id,student_id) SELECT %s,student_id FROM family_invitations WHERE email=%s AND expires_at>UTC_TIMESTAMP()", account["id"], data.email)
    db.run("DELETE FROM family_invitations WHERE email=%s", data.email)
    session(db, account, response, request)
    return {"user": public(account)}


@router.get("/family")
def children(user: Parent, db: DB):
    features.require(db)
    return db.all("SELECT u.id,u.name FROM family_links f JOIN users u ON u.id=f.student_id WHERE f.parent_id=%s ORDER BY u.name", user["id"])


@router.get("/family/{key}")
def child(key: str, user: Parent, db: DB):
    """Exactly what the student sees, so nothing a teacher is still holding is shown here first."""
    features.require(db)
    check(db.one("SELECT 1 FROM family_links WHERE parent_id=%s AND student_id=%s", user["id"], key), 404, "Student not found.")
    student = child_account(db, key)
    handed = {row["taskId"] for row in campus.work(student, db)}
    return {
        "name": student["name"],
        "classes": gradebook.report(student, db)["classes"],
        "attendance": campus.attendance_summary(student, db),
        "marks": campus.attendance(student, db)[:400],
        "results": [
            {k: row[k] for k in ("id", "title", "subject", "status", "score", "maximum", "submittedAt", "feedback", "passPercent")}
            for row in assessments.results(student, db)[:60] if not row["replaced"]
        ],
        "assignments": [{**{k: t[k] for k in ("id", "title", "deadline")}, "handedIn": t["id"] in handed} for t in campus.tasks(student, db)[:60]],
    }
