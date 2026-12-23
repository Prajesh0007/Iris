"""Tells students a day ahead that an assignment is due or an exam opens.

A serverless deployment has no clock of its own, so this runs at most once an hour,
the first time anyone's page checks for notifications.
"""
from datetime import UTC, datetime, timedelta

import features
from auth import digest
from normalization import audience_by_record
from notifications import ids_by_email, send, student_ids


def moment(value):
    try:
        at = datetime.fromisoformat(value or "")
    except ValueError:
        return None
    return at.astimezone(UTC) if at.tzinfo else at.replace(tzinfo=UTC)


def run(db, now=None):
    """Returns how many reminders were due. Safe to call from every request."""
    if not features.ready(db):
        return 0
    now = now or datetime.now(UTC)
    hour = int(now.timestamp()) // 3600
    # The sign-in limits already keep short-lived rows like this one and clear them out.
    if not db.run("INSERT IGNORE INTO auth_limits VALUES(%s,1,%s)", digest(f"reminders:{hour}"), (hour + 1) * 3600).rowcount:
        return 0
    items = [
        ("tasks", row, "Due tomorrow: ", "Hand in before ", "Assignments") for row in db.all("SELECT id,title,deadline at FROM tasks")
    ] + [
        ("exams", row, "Opens soon: ", "Starts at ", "Exams" if row["kind"] == "exam" else "Interviews") for row in db.all(
            """SELECT id,title,kind,start_time at FROM exams e WHERE archived=0 AND publication_state='published' AND start_time IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM practice_papers p WHERE p.exam_id=e.id)"""
        )
    ]
    sent, targets = 0, {}
    for table, row, title, lead, page in items:
        at = moment(row["at"])
        if not at or not now < at <= now + timedelta(hours=24):
            continue
        if not db.run("INSERT IGNORE INTO reminders(record_id,due) VALUES(%s,%s)", row["id"], int(at.timestamp())).rowcount:
            continue
        if table not in targets:
            targets[table] = audience_by_record(db, table, "class")
        people = set()
        for group in targets[table].get(row["id"]) or [None]:
            people |= set(student_ids(db, group))
        if table == "tasks":
            people -= set(ids_by_email(db, [r["student_email"] for r in db.all("SELECT DISTINCT student_email FROM task_submissions WHERE task_id=%s", row["id"])]).values())
        hours = (at - now).total_seconds() / 3600
        send(db, people, "reminder", (title if hours > 12 or table == "exams" else "Due soon: ") + (row["title"] or "Untitled"), lead + at.strftime("%d %b %Y, %H:%M UTC"), page)
        sent += 1
    return sent
