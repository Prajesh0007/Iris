"""Administrator-only account management and single-use teacher invitations."""
import secrets
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import Field

import auth
import features
import mail
import twostep
from auth import Account, Email, address, auth_limit, digest, hash_password, new_reset_token
from db import DB, Database, Model, Title, check, engine, env, uid
from normalization import columns
from notifications import send, send_grouped, student_ids

VERSION = "2026-12-administration-v1"
router = APIRouter()


def migrate(conn):
    if conn.exec_driver_sql("SELECT version FROM schema_migrations WHERE version=%s", (VERSION,)).first():
        return
    conn.exec_driver_sql("INSERT IGNORE INTO roles VALUES ('admin','Account administrator')")
    if "suspended" not in columns(conn, "users"):
        conn.exec_driver_sql("ALTER TABLE users ADD COLUMN suspended BOOLEAN NOT NULL DEFAULT FALSE")
    charset, collation = conn.exec_driver_sql("""SELECT CHARACTER_SET_NAME,COLLATION_NAME
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='id'""").one()
    if not all(value and value.replace("_", "").isalnum() for value in (charset, collation)):
        raise RuntimeError("Invalid user identifier collation")
    conn.exec_driver_sql(f"""CREATE TABLE IF NOT EXISTS teacher_invitations (
      id CHAR(36) PRIMARY KEY,
      email VARCHAR(255) NOT NULL UNIQUE,
      token_digest CHAR(64) NOT NULL UNIQUE,
      created_by VARCHAR(255) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      accepted_at DATETIME,
      revoked_at DATETIME,
      INDEX(expires_at),
      FOREIGN KEY(created_by) REFERENCES users(id)
    ) DEFAULT CHARACTER SET {charset} COLLATE {collation}""")
    conn.exec_driver_sql(f"""CREATE TABLE IF NOT EXISTS account_audit (
      id CHAR(36) PRIMARY KEY,
      actor_id VARCHAR(255) NOT NULL,
      target_email VARCHAR(255) NOT NULL,
      action VARCHAR(32) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX(created_at),
      FOREIGN KEY(actor_id) REFERENCES users(id)
    ) DEFAULT CHARACTER SET {charset} COLLATE {collation}""")
    conn.exec_driver_sql("INSERT INTO schema_migrations(version) VALUES(%s)", (VERSION,))


def administrator(user: Account, request: Request, db: DB):
    """Every lock on the administrator's addresses, so a stolen password or an open browser is not enough."""
    check(user["role"] == "admin", 403, "Administrator access required.")
    # An older database must still let its administrator in to update it.
    if features.ready(db):
        check(not auth.admin_two_step or twostep.enabled(db, user["id"]), 403, "Turn on two-step sign-in first.")
        check(request.method == "GET" or auth.recent(db, request), 428, "Confirm your password to continue.")
    return user


Admin = Annotated[dict, Depends(administrator)]


def audit(db, user, email, action):
    db.run("INSERT INTO account_audit(id,actor_id,target_email,action,created_at) VALUES(%s,%s,%s,%s,UTC_TIMESTAMP())", uid(), user["id"], email, action)


class Invite(Model):
    email: Email


class AcceptInvite(Invite):
    token: str = Field(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]{43}$")
    name: Title
    password: str = Field(min_length=12, max_length=72)


class AccountChange(Model):
    action: Literal["approve", "suspend", "restore", "promote_teacher", "demote_student", "two_step_off"]


class BulkChange(Model):
    ids: list[str] = Field(min_length=1, max_length=50)
    action: Literal["approve", "suspend", "restore"]


class Person(Model):
    name: Title
    email: Email
    role: Literal["student", "teacher"] = "student"


class People(Model):
    # Hashing nothing and sending nothing keeps this quick. Longer files are sent in parts.
    people: list[Person] = Field(min_length=1, max_length=100)
    classId: Title | None = None


class InitialAdmin(Model):
    setup_key: str = Field(min_length=32, max_length=256)
    name: Title
    email: Email
    password: str = Field(min_length=12, max_length=72)


@router.get("/auth/admin-setup")
def admin_setup_status(db: DB):
    if db.one("SELECT id FROM users WHERE role='admin' LIMIT 1"):
        return {"state": "complete"}
    return {"state": "open" if len(env("IRIS_ADMIN_SETUP_KEY", "")) >= 32 else "unconfigured"}


@router.post("/auth/admin-setup", status_code=201)
def create_initial_admin(data: InitialAdmin, request: Request):
    auth_limit("admin-setup", address(request), 5)
    configured = env("IRIS_ADMIN_SETUP_KEY", "")
    check(len(configured) >= 32, 503, "Administrator setup is unavailable.")
    check(secrets.compare_digest(data.setup_key.encode(), configured.encode()), 403, "Invalid setup key.")
    hashed = hash_password(data.password, data.email, data.name)
    with engine.begin() as conn:
        db = Database(conn)
        # The role row serializes concurrent setup attempts across instances.
        check(db.one("SELECT code FROM roles WHERE code='admin' FOR UPDATE"), 503, "Administrator setup is unavailable.")
        check(not db.one("SELECT id FROM users WHERE role='admin' LIMIT 1"), 409, "Administrator setup is complete.")
        check(not db.one("SELECT id FROM users WHERE email=%s", data.email), 409,
              "This email already has an account. Use a different email for initial setup.")
        db.run("INSERT INTO users(id,name,email,password_hash,role,approved,suspended) VALUES(%s,%s,%s,%s,'admin',TRUE,FALSE)", uid(), data.name, data.email, hashed)
    return {"created": True}


ACCOUNT_STATES = {
    "all": "",
    "pending": " AND NOT approved AND NOT suspended",
    "suspended": " AND suspended",
    "student": " AND role='student'",
    "teacher": " AND role='teacher'",
    "parent": " AND role='parent'",
}


@router.get("/admin/accounts")
def accounts(
    user: Admin, db: DB, search: str = "", page: int = 1,
    state: Literal["all", "pending", "suspended", "student", "teacher", "parent"] = "all",
):
    check(1 <= page <= 10000 and len(search) <= 200, 400, "Invalid search.")
    term = "%" + search.lower().replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
    condition = " WHERE (LOWER(name) LIKE %s ESCAPE '!' OR LOWER(email) LIKE %s ESCAPE '!')" + ACCOUNT_STATES[state]
    total = db.one("SELECT COUNT(*) total FROM users" + condition, term, term)["total"]
    two_step = ",EXISTS(SELECT 1 FROM two_step t WHERE t.user_id=users.id AND t.confirmed) twoStep" if features.ready(db) else ",0 twoStep"
    rows = db.all(f"SELECT id,name,email,role,approved,suspended,created_at{two_step} FROM users" + condition + " ORDER BY created_at DESC,id LIMIT 50 OFFSET %s", term, term, (page-1)*50)
    counts = db.one("""SELECT COUNT(*) total,
        COALESCE(SUM(role='teacher' AND approved AND NOT suspended),0) teachers,
        COALESCE(SUM(role='student' AND approved AND NOT suspended),0) students,
        COALESCE(SUM(NOT approved AND NOT suspended),0) pending,
        COALESCE(SUM(suspended),0) suspended FROM users""")
    return {"accounts": rows, "total": total, "counts": counts}


@router.get("/admin/invitations")
def invitations(user: Admin, db: DB):
    return db.all("""SELECT id,email,created_at,expires_at,accepted_at,revoked_at,
        CASE WHEN revoked_at IS NOT NULL THEN 'Revoked' WHEN accepted_at IS NOT NULL THEN 'Accepted'
             WHEN expires_at<=UTC_TIMESTAMP() THEN 'Expired' ELSE 'Pending' END status
        FROM teacher_invitations ORDER BY created_at DESC,id LIMIT 100""")


@router.get("/admin/audit")
def audit_log(user: Admin, db: DB):
    return db.all("""SELECT a.id,u.name actor,a.target_email,a.action,a.created_at
        FROM account_audit a JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC,a.id LIMIT 100""")


@router.post("/admin/invitations", status_code=201)
def invite(data: Invite, user: Admin, db: DB):
    check(not db.one("SELECT id FROM users WHERE email=%s", data.email), 409,
          "This account already exists. Manage its access in Accounts.")
    token = secrets.token_urlsafe(32)
    key = uid()
    existing = db.one("SELECT id,accepted_at,revoked_at,expires_at>UTC_TIMESTAMP() active FROM teacher_invitations WHERE email=%s FOR UPDATE", data.email)
    if existing:
        check(existing["revoked_at"] or not existing["active"], 409, "An invitation is already active. Revoke it before issuing another.")
        key = existing["id"]
        db.run("""UPDATE teacher_invitations SET token_digest=%s,created_by=%s,created_at=UTC_TIMESTAMP(),
            expires_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 72 HOUR),accepted_at=NULL,revoked_at=NULL WHERE id=%s""", digest(token), user["id"], key)
    else:
        db.run("""INSERT INTO teacher_invitations(id,email,token_digest,created_by,created_at,expires_at)
            VALUES(%s,%s,%s,%s,UTC_TIMESTAMP(),DATE_ADD(UTC_TIMESTAMP(),INTERVAL 72 HOUR))""", key, data.email, digest(token), user["id"])
    audit(db, user, data.email, "teacher_invited")
    emailed = mail.enabled() and mail.send(
        data.email,
        "Your Iris teacher invitation",
        "You have been invited to teach on Iris. Open this link within 72 hours to create your account. It works once.",
        "teacher-invitation=" + token,
    )
    return {"id": key, "token": token, "emailed": emailed}


@router.post("/admin/invitations/{key}/revoke", status_code=204)
def revoke(key: str, user: Admin, db: DB):
    row = db.one("SELECT email FROM teacher_invitations WHERE id=%s AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE", key)
    check(row, 404, "Invitation is no longer available.")
    db.run("UPDATE teacher_invitations SET revoked_at=UTC_TIMESTAMP() WHERE id=%s", key)
    audit(db, user, row["email"], "invitation_revoked")


@router.post("/auth/teacher-invitation", status_code=201)
def accept(data: AcceptInvite, request: Request, db: DB):
    auth_limit("teacher-invitation", address(request), 10)
    hashed = hash_password(data.password, data.email, data.name)
    row = db.one("""SELECT id,email,created_by FROM teacher_invitations WHERE token_digest=%s AND email=%s
        AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>UTC_TIMESTAMP() FOR UPDATE""", digest(data.token), data.email)
    check(row, 400, "This invitation is invalid, expired or already used.")
    check(not db.one("SELECT id FROM users WHERE email=%s", row["email"]), 409, "An account already exists. Contact your administrator.")
    db.run("INSERT INTO users(id,name,email,password_hash,role,approved) VALUES(%s,%s,%s,%s,'teacher',FALSE)", uid(), data.name, row["email"], hashed)
    db.run("UPDATE teacher_invitations SET accepted_at=UTC_TIMESTAMP() WHERE id=%s", row["id"])
    send_grouped(
        db, row["created_by"], "teacher-accounts", "account",
        lambda n: f"{n} invited teacher{'s' if n > 1 else ''} awaiting approval", "Accounts",
    )
    return {"pending": True}


@router.post("/admin/accounts/bulk")
def change_many(data: BulkChange, user: Admin, db: DB):
    """Accounts that are already in the wanted state, or that nobody may change, are left alone."""
    state = {"approve": "NOT approved AND NOT suspended", "suspend": "NOT suspended", "restore": "suspended"}[data.action]
    ids = list(dict.fromkeys(data.ids))
    marks = ",".join(["%s"] * len(ids))
    # A removed identity keeps its row for the marks and is never opened again.
    rows = db.all(f"SELECT id,email FROM users WHERE id IN ({marks}) AND role<>'admin' AND email NOT LIKE '%%@removed.invalid' AND {state} ORDER BY id FOR UPDATE", *ids)
    change = {"approve": "approved=TRUE", "suspend": "suspended=TRUE", "restore": "suspended=FALSE"}[data.action]
    for row in rows:
        db.run(f"UPDATE users SET {change} WHERE id=%s", row["id"])
        db.run("DELETE FROM sessions WHERE user_id=%s", row["id"])
        audit(db, user, row["email"], data.action)
    return {"changed": len(rows)}


@router.post("/admin/import", status_code=201)
def import_people(data: People, user: Admin, db: DB):
    """Create approved accounts from a list. Each person gets a link that works once to choose a password."""
    features.require(db)
    group = data.classId and db.one("SELECT id FROM classes WHERE id=%s FOR UPDATE", data.classId)
    check(not data.classId or group, 400, "Unknown class")
    people = {person.email: person for person in data.people}
    marks = ",".join(["%s"] * len(people))
    taken = {row["email"].lower() for row in db.all(f"SELECT email FROM users WHERE email IN ({marks})", *people)}
    created = []
    for email, person in people.items():
        if email not in taken:
            key = uid()
            db.run("INSERT INTO users(id,name,email,password_hash,role,approved) VALUES(%s,%s,%s,'',%s,TRUE)", key, person.name, email, person.role)
            audit(db, user, email, "account_imported")
            created.append({"name": person.name, "email": email, "role": person.role, "token": new_reset_token(db, key, 168)})
        if group and person.role == "student":
            db.run("INSERT IGNORE INTO class_members(class_id,email) VALUES(%s,%s)", group["id"], email)
    return {"created": created, "skipped": sorted(taken)}


@router.get("/admin/classes")
def class_names(user: Admin, db: DB):
    return db.all("SELECT id,name FROM classes ORDER BY name")


@router.post("/admin/accounts/{key}", status_code=204)
def change_account(key: str, data: AccountChange, user: Admin, db: DB):
    target = db.one("SELECT email,role,approved,suspended FROM users WHERE id=%s FOR UPDATE", key)
    check(target, 404, "Account not found.")
    check(target["role"] != "admin", 403, "Administrator access can only be changed by the operator.")
    action = data.action
    if action == "approve":
        check(not target["suspended"] and not target["approved"], 409, "Account cannot be approved in its current state.")
        db.run("UPDATE users SET approved=TRUE WHERE id=%s", key)
    elif action == "suspend":
        check(not target["suspended"], 409, "Account is already suspended.")
        db.run("UPDATE users SET suspended=TRUE WHERE id=%s", key)
    elif action == "restore":
        check(target["suspended"], 409, "Account is not suspended.")
        check(not target["email"].endswith("@removed.invalid"), 409, "This person’s identity was removed, so the account can’t be opened again.")
        db.run("UPDATE users SET suspended=FALSE WHERE id=%s", key)
    elif action == "two_step_off":
        # For someone who lost their phone and their backup codes. Check who is asking first.
        features.require(db)
        check(db.run("DELETE FROM two_step WHERE user_id=%s AND confirmed", key).rowcount, 409, "This account doesn’t use two-step sign-in.")
    else:
        check(not target["suspended"], 409, "Restore this account before changing its role.")
        check(target["role"] in ("student", "teacher"), 409, "A parent account can’t become a student or teacher.")
        new_role = "teacher" if action == "promote_teacher" else "student"
        check(target["role"] != new_role, 409, "This role is already assigned.")
        db.run("UPDATE users SET role=%s,approved=TRUE WHERE id=%s", new_role, key)
    db.run("DELETE FROM sessions WHERE user_id=%s", key)
    audit(db, user, target["email"], action)


class Handover(Model):
    email: Email


@router.post("/admin/accounts/{key}/handover", status_code=201)
def hand_over(key: str, data: Handover, user: Admin, db: DB):
    """Give a teacher's papers, classes and shared work to a colleague, for example when they leave."""
    features.require(db)
    source = db.one("SELECT id,name,email FROM users WHERE id=%s AND role<>'admin' FOR UPDATE", key)
    check(source, 404, "Account not found.")
    target = db.one("SELECT id,name,email FROM users WHERE email=%s AND role='teacher' AND approved AND NOT suspended FOR UPDATE", data.email)
    check(target and target["id"] != key, 400, "Choose another approved teacher.")
    papers = db.run("UPDATE exams SET owner_id=%s WHERE owner_id=%s", target["id"], key).rowcount
    papers += db.run("UPDATE live_interviews SET owner_id=%s WHERE owner_id=%s", target["id"], key).rowcount
    items = db.run("UPDATE record_owners SET owner_id=%s WHERE owner_id=%s", target["id"], key).rowcount
    # The new teacher may already share one of these classes.
    db.run("INSERT IGNORE INTO class_teachers(class_id,user_id) SELECT class_id,%s FROM class_teachers WHERE user_id=%s", target["id"], key)
    db.run("DELETE FROM class_teachers WHERE user_id=%s", key)
    check(papers + items, 409, f"{source['name']} has nothing to hand over.")
    send(db, [target["id"]], "account", f"You now look after {source['name']}'s work",
         f"{papers} exams and interviews, and {items} classes, notices, resources, assignments or events.", "Exams")
    audit(db, user, source["email"], "work_handed_over")
    return {"papers": papers, "items": items}


@router.post("/admin/accounts/{key}/reset", status_code=201)
def issue_reset(key: str, user: Admin, db: DB):
    """Create a private, single-use password link. The token is returned once."""
    features.require(db)
    target = db.one("SELECT email,role,suspended FROM users WHERE id=%s FOR UPDATE", key)
    check(target, 404, "Account not found.")
    check(target["role"] != "admin", 403, "Administrator access can only be changed by the operator.")
    check(not target["suspended"], 409, "Restore this account before issuing a password link.")
    token = new_reset_token(db, key)
    audit(db, user, target["email"], "password_link_issued")
    return {"token": token}


@router.get("/admin/overview")
def overview(user: Admin, db: DB):
    counts = db.one("""SELECT
        (SELECT COUNT(*) FROM users WHERE role='student' AND approved AND NOT suspended) students,
        (SELECT COUNT(*) FROM users WHERE role='teacher' AND approved AND NOT suspended) teachers,
        (SELECT COUNT(*) FROM users WHERE NOT approved AND NOT suspended) pending,
        (SELECT COUNT(*) FROM classes) classes,
        (SELECT COUNT(*) FROM exams WHERE archived=0 AND publication_state='published' AND owner_id IS NOT NULL) assessments,
        (SELECT COUNT(DISTINCT user_id) FROM sessions WHERE expires>NOW()) signedIn""")
    # Submission times are stored as ISO text, which sorts chronologically.
    days = db.all("""SELECT LEFT(submitted_at,10) day,COUNT(*) total FROM submissions
        WHERE submitted_at>=DATE_FORMAT(DATE_SUB(UTC_DATE(),INTERVAL 13 DAY),'%%Y-%%m-%%d')
        GROUP BY LEFT(submitted_at,10) ORDER BY day""")
    return {"counts": counts, "submissions": days, "upgraded": features.ready(db)}


@router.post("/admin/database/upgrade")
def upgrade_database(user: Admin, db: DB):
    """Create the additive campus tables. Existing tables and rows are not changed."""
    auth_limit("database-upgrade", user["id"], 5)
    # Signing in read the users table in this transaction. End it first, because
    # creating a table that references users waits for every open reader.
    db.run("COMMIT")
    applied = features.upgrade()
    if applied:
        audit(db, user, user["email"], "database_upgraded")
    return {"applied": applied}


class Broadcast(Model):
    title: Title
    message: str = Field(default="", max_length=500)
    audience: Literal["everyone", "students", "teachers"]


@router.post("/admin/broadcast", status_code=201)
def broadcast(data: Broadcast, user: Admin, db: DB):
    features.require(db)
    # student_ids applies the sign-in rule, which depends on whether approval is required.
    users = student_ids(db) if data.audience != "teachers" else []
    if data.audience != "students":
        users += [row["id"] for row in db.all(
            "SELECT id FROM users WHERE role='teacher' AND approved AND NOT suspended"
        )]
    send(db, users, "announcement", data.title, data.message)
    audit(db, user, data.audience, "broadcast_sent")
    return {"recipients": len(users)}
