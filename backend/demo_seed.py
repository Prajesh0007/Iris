"""Populate a dedicated localhost demo database. Run with DB_NAME=Iris_demo."""

import argparse
from base64 import b64encode
from datetime import UTC, datetime, timedelta

import bcrypt

from assessments import Exam, Start, create, start, write
from campus import (
    Attachment,
    Event,
    Group,
    Notice,
    Resource,
    Roll,
    Task,
    Work,
    create_group,
    event,
    note,
    notice,
    record,
    submit,
    task,
)
from db import Database, engine, env, migrate, uid

DEMO_PASSWORD = "Iris Demo Practice 2026!"
TEACHER_EMAIL = "iris-teacher@example.org"
STUDENT_EMAIL = "iris-student@example.org"


def account(db, email, name, role, password_hash):
    user = {"id": uid(), "email": email, "name": name, "role": role}
    db.run(
        "INSERT INTO users(id,email,name,role,password_hash,approved) VALUES(%s,%s,%s,%s,%s,1)",
        user["id"],
        email,
        name,
        role,
        password_hash,
    )
    return user


def seed(db):
    password_hash = bcrypt.hashpw(DEMO_PASSWORD.encode(), bcrypt.gensalt()).decode()
    teacher = account(db, TEACHER_EMAIL, "Maya Chen (Demo)", "teacher", password_hash)
    student = account(db, STUDENT_EMAIL, "Nina Patel (Demo)", "student", password_hash)
    class_id = create_group(
        Group(name="[Demo] Design Lab", students=[student["email"]]), teacher, db
    )["id"]
    now = datetime.now(UTC)
    common = {
        "kind": "exam",
        "description": "Temporary practice data for the Iris demo.",
        "subject": "Web fundamentals",
        "durationMinutes": 20,
        "classId": class_id,
        "startTime": None,
        "shuffleQuestions": False,
        "passPercent": 70,
    }
    questions = [
        {
            "type": "mcq",
            "questionText": "Which heading conveys the page title?",
            "points": 2,
            "options": ["h1", "small", "div"],
            "correctOptionIndex": 0,
            "category": "Semantics",
        },
        {
            "type": "exact",
            "questionText": "What three-letter language styles web pages?",
            "points": 3,
            "exactAnswer": "CSS",
            "category": "Styling",
        },
        {
            "type": "multiple",
            "questionText": "Select the portable raster image formats.",
            "points": 6,
            "options": ["PNG", "WebP", "HTML"],
            "correctOptionIndexes": [0, 1],
            "scoring": "partial",
            "penalty": 1,
            "difficulty": "intermediate",
            "category": "Media",
        },
    ]
    for title, state in (
        ("Interface essentials", "published"),
        ("Media and layout revision", "draft"),
        ("Completed fundamentals", "published"),
    ):
        result = create(
            Exam(
                **common,
                title="[Demo] " + title,
                questions=questions,
                publicationState=state,
            ),
            teacher,
            db,
        )
    attempt = start(result["id"], Start(), student, db)
    ids = [q["id"] for q in attempt["questions"]]
    write(db, attempt["id"], student, dict(zip(ids, [0, "css", [0, 1]], strict=True)))
    create(
        Exam(
            **{**common, "kind": "interview", "subject": "Frontend"},
            title="[Demo] Frontend interview",
            questions=[
                {
                    "type": "written",
                    "questionText": "Explain keyboard focus to a new teammate.",
                    "points": 10,
                },
                {
                    "type": "coding",
                    "questionText": "Write a function that formats an exam duration.",
                    "points": 5,
                },
            ],
        ),
        teacher,
        db,
    )

    file = Attachment(
        filename="demo-reading.txt",
        data="data:text/plain;base64," + b64encode(b"Iris demo reading").decode(),
    )
    task(
        Task(
            title="[Demo] Interface checklist",
            description="Attach your checklist.",
            classId=class_id,
            file=file,
            deadline=now + timedelta(days=3),
        ),
        teacher,
        db,
    )
    task_id = db.one(
        "SELECT id FROM tasks WHERE title=%s", "[Demo] Interface checklist"
    )["id"]
    submit(Work(taskId=task_id, file=file), student, db)
    note(
        Resource(
            title="[Demo] Accessibility guide",
            description="Practice resource.",
            classId=class_id,
            file=file,
        ),
        teacher,
        db,
    )
    record(
        Roll(classId=class_id, date=now.date(), period=1, present=[student["email"]]),
        teacher,
        db,
    )
    event(
        Event(
            title="[Demo] Review session",
            date=now + timedelta(days=2),
            description="Optional practice",
        ),
        teacher,
        db,
    )
    notice(
        Notice(title="[Demo] Lab is open", description="Try the practice assessment."),
        teacher,
        db,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Clear data generated in the Iris_demo database.",
    )
    args = parser.parse_args()
    if (
        engine.url.database != "Iris_demo"
        or engine.url.host not in {"localhost", "127.0.0.1", "::1"}
        or env("VERCEL") == "1"
        or env("NODE_ENV") == "production"
    ):
        parser.error(
            "Use a dedicated local Iris_demo database. Production seeding is disabled."
        )
    migrate()
    with engine.begin() as conn:
        db = Database(conn)
        state = db.all("SELECT email FROM users")
        fixture_emails = {TEACHER_EMAIL, STUDENT_EMAIL}
        if state and {row["email"] for row in state} != fixture_emails:
            parser.error("Iris_demo contains non-demo user accounts.")
        if args.reset:
            if not state:
                parser.error("No demo seed was found.")
            for table in (
                "submissions",
                "attempts",
                "assessment_questions",
                "exams",
                "attendance",
                "task_submissions",
                "tasks",
                "notes",
                "academic_events",
                "notices",
                "class_members",
                "classes",
                "sessions",
                "google_identities",
                "google_challenges",
                "auth_limits",
                "users",
            ):
                db.run(f"DELETE FROM {table}")
            print("Cleared demo data. Run demo_seed.py again to recreate it.")
            return
        if not state:
            seed(db)
    print(f"Demo teacher: {TEACHER_EMAIL}")
    print(f"Demo student: {STUDENT_EMAIL}")
    print(f"Local demo password: {DEMO_PASSWORD}")


if __name__ == "__main__":
    main()
