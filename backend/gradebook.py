"""One table of marks for a class, and the same marks as a student's report card."""
from datetime import UTC, datetime
from time import time

from fastapi import APIRouter
from pydantic import StrictInt, model_validator

import features
from auth import Email, Teacher, User
from campus import attendance_totals, locked_ids, names_by_email, with_details
from classroom import managed_class, team
from db import DB, Model, check
from exports import csv_response

router = APIRouter()
DEFAULTS = {"exams": 60, "assignments": 40, "attendance": 0, "missingZero": False}


def read_weights(db, class_id):
    row = db.one("SELECT exams,assignments,attendance,missing_zero missingZero FROM grade_weights WHERE class_id=%s", class_id)
    return {**row, "missingZero": bool(row["missingZero"])} if row else dict(DEFAULTS)


def share(earned, maximum):
    return round(earned * 100 / maximum, 1) if maximum else None


def book(db, class_id, only=None, student=False):
    """Marks of every member, or of one. A student never sees results their teacher is still holding."""
    teachers, weights = team(db, class_id), read_weights(db, class_id)
    emails = [only] if only else [row["email"].lower() for row in db.all("SELECT email FROM class_members WHERE class_id=%s ORDER BY email", class_id)]
    names = names_by_email(db, emails)
    cells = {email: {} for email in emails}
    items = []
    one, params = (" AND s.{}=%s", (only,)) if only else ("", ())
    exams = db.all(
        """SELECT e.id,e.title,e.kind,e.owner_id,e.created_at at,p.closes_at closes,COALESCE(p.held AND p.released_at IS NULL,0) held,
        (SELECT SUM(q.points)*COALESCE(MAX(d.amount)/COUNT(*),1) FROM assessment_questions q LEFT JOIN exam_draws d ON d.exam_id=q.exam_id WHERE q.exam_id=e.id) maximum
        FROM exams e JOIN exams_class_targets t ON t.record_id=e.id AND t.class_id=%s LEFT JOIN exam_policies p ON p.exam_id=e.id
        LEFT JOIN practice_papers x ON x.exam_id=e.id WHERE e.publication_state='published' AND x.exam_id IS NULL ORDER BY e.created_at,e.id""", class_id,
    )
    results, later = {}, set()
    for row in db.all(
        """SELECT s.exam_id,LOWER(s.candidate_email) email,s.status,s.score,s.max_score maximum FROM submissions s
        JOIN exams_class_targets t ON t.record_id=s.exam_id AND t.class_id=%s
        WHERE NOT EXISTS(SELECT 1 FROM replaced_submissions o WHERE o.submission_id=s.id)""" + one.format("candidate_email"), class_id, *params,
    ):
        results[row["exam_id"], row["email"]] = row
    for row in db.all(
        """SELECT w.exam_id,LOWER(u.email) email FROM exam_allowances w JOIN users u ON u.id=w.user_id
        JOIN exams_class_targets t ON t.record_id=w.exam_id AND t.class_id=%s WHERE w.open_until>%s""", class_id, int(time() * 1000),
    ):
        later.add((row["exam_id"], row["email"]))
    for exam in exams:
        # Papers by teachers outside the class stay with the teacher who wrote them.
        if teachers and exam["owner_id"] not in teachers:
            continue
        held = student and exam["held"]
        items.append({"id": exam["id"], "kind": "exams", "title": exam["title"], "maximum": int(exam["maximum"] or 0) or None, "held": bool(held)})
        for email in emails:
            row = results.get((exam["id"], email))
            if held:
                cells[email][exam["id"]] = {"state": "held"}
            elif row and row["status"] == "Graded":
                cells[email][exam["id"]] = {"state": "marked", "score": row["score"], "maximum": row["maximum"]}
            elif row:
                cells[email][exam["id"]] = {"state": "waiting"}
            elif exam["closes"] and exam["closes"] < time() * 1000 and (exam["id"], email) not in later:
                cells[email][exam["id"]] = {"state": "missing", "score": 0, "maximum": int(exam["maximum"] or 0)}
    teams = {}
    for row in db.all("SELECT g.task_id,g.name,LOWER(g.email) email FROM project_groups g JOIN tasks_class_targets t ON t.record_id=g.task_id AND t.class_id=%s", class_id):
        teams.setdefault((row["task_id"], row["name"]), []).append(row["email"])
    mates = {(task, email): group for (task, _), group in teams.items() for email in group}
    # A student in a project group is marked on work that somebody else may have handed in.
    mine = """ AND (s.student_email=%s OR EXISTS(SELECT 1 FROM project_groups a JOIN project_groups b ON b.task_id=a.task_id AND b.name=a.name
        WHERE a.task_id=s.task_id AND a.email=s.student_email AND b.email=%s))""" if only else ""
    work = {}
    for row in db.all(
        """SELECT s.task_id,LOWER(s.student_email) email,r.score,r.maximum FROM task_submissions s JOIN tasks_class_targets t ON t.record_id=s.task_id AND t.class_id=%s
        LEFT JOIN work_reviews r ON r.submission_id=s.id WHERE 1=1""" + mine + " ORDER BY s.submitted_at,s.id", class_id, *params, *params,
    ):
        # The latest marked file counts. A newer one that is still waiting does not hide it.
        for email in mates.get((row["task_id"], row["email"]), [row["email"]]):
            if row["score"] is not None or (row["task_id"], email) not in work:
                work[row["task_id"], email] = row
    now = datetime.now(UTC)
    for task in db.all(
        """SELECT t.id,t.title,t.deadline,COALESCE(d.maximum,10) maximum,COALESCE(d.allow_late,0) late FROM tasks t
        JOIN tasks_class_targets c ON c.record_id=t.id AND c.class_id=%s LEFT JOIN task_details d ON d.task_id=t.id ORDER BY t.deadline,t.id""", class_id,
    ):
        items.append({"id": task["id"], "kind": "assignments", "title": task["title"], "maximum": task["maximum"], "held": False})
        for email in emails:
            row = work.get((task["id"], email))
            if row and row["score"] is not None:
                cells[email][task["id"]] = {"state": "marked", "score": row["score"], "maximum": row["maximum"]}
            elif row:
                cells[email][task["id"]] = {"state": "waiting"}
            elif not task["late"] and datetime.fromisoformat(task["deadline"]) < now:
                cells[email][task["id"]] = {"state": "missing", "score": 0, "maximum": task["maximum"]}
    condition, values = ("a.class_id=%s AND a.student_email=%s", (class_id, only)) if only else ("a.class_id=%s", (class_id,))
    attendance = {row["email"].lower(): row for row in attendance_totals(db, condition, *values)}
    rows = []
    for email in emails:
        averages = {"attendance": attendance[email]["rate"] if email in attendance else None}
        for kind in ("exams", "assignments"):
            counted = [
                cell for item in items if item["kind"] == kind and (cell := cells[email].get(item["id"]))
                and (cell["state"] == "marked" or (cell["state"] == "missing" and weights["missingZero"]))
            ]
            averages[kind] = share(sum(cell["score"] for cell in counted), sum(cell["maximum"] for cell in counted))
        # A part with no marks yet is left out, so an early grade is not dragged down by it.
        parts = [(weights[kind], value) for kind, value in averages.items() if value is not None and weights[kind]]
        total = sum(weight for weight, _ in parts)
        rows.append({
            "email": email, "name": names.get(email), "cells": cells[email], "averages": averages,
            "final": round(sum(weight * value for weight, value in parts) / total, 1) if total else None,
            "sessions": {key: attendance[email][key] for key in ("present", "late", "absent", "excused")} if email in attendance else None,
        })
    return {"items": items, "rows": rows, "weights": weights}


@router.get("/classes/{key}/gradebook")
def gradebook(key: str, user: Teacher, db: DB):
    group = managed_class(db, key, user)
    return {"name": group["name"], **book(db, key)}


class Weights(Model):
    exams: StrictInt
    assignments: StrictInt
    attendance: StrictInt
    missingZero: bool = False

    @model_validator(mode="after")
    def validate_total(self):
        if min(self.exams, self.assignments, self.attendance) < 0 or self.exams + self.assignments + self.attendance != 100:
            raise ValueError("The three weights must add up to 100.")
        return self


@router.put("/classes/{key}/weights", status_code=204)
def set_weights(key: str, data: Weights, user: Teacher, db: DB):
    managed_class(db, key, user)
    db.run(
        "REPLACE INTO grade_weights(class_id,exams,assignments,attendance,missing_zero) VALUES(%s,%s,%s,%s,%s)",
        key, data.exams, data.assignments, data.attendance, data.missingZero,
    )


@router.get("/classes/{key}/gradebook/export")
def export(key: str, user: Teacher, db: DB):
    data = gradebook(key, user, db)
    words = {"waiting": "Waiting for marks", "missing": "Missing"}

    def cell(row, item):
        value = row["cells"].get(item["id"])
        return "" if not value else value["score"] if value["state"] == "marked" else words[value["state"]]

    return csv_response(
        data["name"] + " gradebook.csv",
        ["Name", "Email", *[f"{item['title']} ({item['maximum'] or 'marks'})" for item in data["items"]], "Exams %", "Assignments %", "Attendance %", "Final %"],
        [[row["name"], row["email"], *[cell(row, item) for item in data["items"]], row["averages"]["exams"],
          row["averages"]["assignments"], row["averages"]["attendance"], row["final"]] for row in data["rows"]],
    )


@router.get("/report")
def report(user: User, db: DB, email: Email = ""):
    """A student's own marks in every class, or one student's marks in the classes this teacher manages."""
    features.require(db)
    student = user["role"] == "student"
    email = user["email"] if student else email.lower()
    person = db.one("SELECT name,email FROM users WHERE email=%s AND role='student'", email)
    check(person, 404, "Student not found.")
    locked = locked_ids(db, user)
    groups = with_details(db, [
        row for row in db.all("SELECT c.id,c.name FROM class_members m JOIN classes c ON c.id=m.class_id WHERE m.email=%s ORDER BY c.name", email)
        if row["id"] not in locked
    ])
    check(student or groups, 404, "This student is not in a class you teach.")
    classes = []
    for group in groups:
        data = book(db, group["id"], email.lower(), student)
        row = data["rows"][0]
        classes.append({
            **{key: group[key] for key in ("id", "name", "subject", "section", "term")}, "weights": data["weights"],
            "items": [{**item, **row["cells"].get(item["id"], {"state": "open"})} for item in data["items"]],
            **{key: row[key] for key in ("averages", "final", "sessions")},
        })
    return {"name": person["name"], "email": person["email"], "classes": classes}
