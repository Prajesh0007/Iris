"""In-app notifications. Sending is a no-op until the campus tables exist."""
from fastapi import APIRouter
from pydantic import Field

import features
from auth import Account, approval
from db import DB, Model, uid

router = APIRouter(prefix="/notifications")
KEEP_DAYS = 90


def student_ids(db, class_id=None):
    """Active students who can sign in, optionally limited to one class."""
    active = "role='student' AND NOT suspended" + (" AND approved" if approval else "")
    if not class_id:
        return [row["id"] for row in db.all("SELECT id FROM users WHERE " + active)]
    emails = [
        row["email"]
        for row in db.all("SELECT email FROM class_members WHERE class_id=%s", class_id)
    ]
    return list(ids_by_email(db, emails, active).values())


def ids_by_email(db, emails, condition="NOT suspended"):
    found = {}
    emails = list(emails)
    for start in range(0, len(emails), 500):
        chunk = emails[start:start + 500]
        marks = ",".join(["%s"] * len(chunk))
        for row in db.all(f"SELECT id,email FROM users WHERE {condition} AND email IN ({marks})", *chunk):
            found[row["email"].lower()] = row["id"]
    return found


def send(db, users, kind, title, body="", link=""):
    users = list(dict.fromkeys(users))
    if not users or not features.ready(db):
        return
    db.conn.exec_driver_sql(
        """INSERT INTO notifications(id,user_id,kind,title,body,link,created_at)
        VALUES(%s,%s,%s,%s,%s,%s,UTC_TIMESTAMP(6))""",
        [(uid(), user, kind, title[:255], body[:500], link) for user in users],
    )
    db.notified.update(users)


def send_grouped(db, user, group, kind, describe, link=""):
    """Collapse repeated events into one unread notification with a running count."""
    if not user or not features.ready(db):
        return
    db.notified.add(user)
    # Serialize on the recipient so concurrent events update one row.
    db.one("SELECT id FROM users WHERE id=%s FOR UPDATE", user)
    current = db.one(
        "SELECT id,tally FROM notifications WHERE user_id=%s AND group_key=%s AND read_at IS NULL LIMIT 1",
        user,
        group,
    )
    if current:
        count = current["tally"] + 1
        db.run(
            "UPDATE notifications SET tally=%s,title=%s,created_at=UTC_TIMESTAMP(6) WHERE id=%s",
            count,
            describe(count)[:255],
            current["id"],
        )
        return
    db.run(
        """INSERT INTO notifications(id,user_id,kind,title,link,group_key,created_at)
        VALUES(%s,%s,%s,%s,%s,%s,UTC_TIMESTAMP(6))""",
        uid(),
        user,
        kind,
        describe(1)[:255],
        link,
        group,
    )


@router.get("")
def inbox(user: Account, db: DB):
    if not features.ready(db):
        return {"available": False, "unread": 0, "items": []}
    # Imported here because reminders depends on this module.
    import reminders

    reminders.run(db)
    items = db.all(
        """SELECT id,kind,title,body,link,created_at createdAt,read_at IS NOT NULL isRead
        FROM notifications WHERE user_id=%s ORDER BY created_at DESC,id LIMIT 50""",
        user["id"],
    )
    unread = db.one(
        "SELECT COUNT(*) total FROM notifications WHERE user_id=%s AND read_at IS NULL", user["id"]
    )["total"]
    for item in items:
        item["createdAt"] = item["createdAt"].isoformat() + "Z"
        item["read"] = bool(item.pop("isRead"))
    return {"available": True, "unread": unread, "items": items}


class Selection(Model):
    ids: list[str] | None = Field(default=None, max_length=50)


@router.post("/read", status_code=204)
def mark_read(data: Selection, user: Account, db: DB):
    features.require(db)
    scope, params = "", ()
    if data.ids is not None:
        if not data.ids:
            return
        scope, params = f" AND id IN ({','.join(['%s'] * len(data.ids))})", tuple(data.ids)
    db.run(
        "UPDATE notifications SET read_at=UTC_TIMESTAMP() WHERE user_id=%s AND read_at IS NULL" + scope,
        user["id"],
        *params,
    )
    db.run(
        "DELETE FROM notifications WHERE user_id=%s AND created_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL %s DAY)",
        user["id"],
        KEEP_DAYS,
    )


@router.post("/clear", status_code=204)
def clear(user: Account, db: DB):
    features.require(db)
    db.run("DELETE FROM notifications WHERE user_id=%s AND read_at IS NOT NULL", user["id"])
