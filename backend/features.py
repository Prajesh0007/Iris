"""Additive "campus" schema: notifications, notebook, session details, password
links, assessment policies and coursework grading.

Every object here is a new table. Existing tables are never altered, so the
previous release keeps working against an upgraded database and this release
keeps working against a database that has not been upgraded yet.
"""
import re

from db import DatabaseUnavailable, check, engine

VERSION = "2026-12-campus-v2"
PENDING = "This feature needs a database update. Ask your Iris administrator to apply it."

_ready = False


def ready(db):
    """True once the additive tables exist. Only a positive answer is cached."""
    global _ready
    if not _ready:
        _ready = bool(db.one("SELECT version FROM schema_migrations WHERE version=%s", VERSION))
    return _ready


def require(db):
    check(ready(db), 503, PENDING)


def reference(conn, table, column="id"):
    """Column definition that is foreign-key compatible with an existing column."""
    kind, charset, collation = conn.exec_driver_sql(
        """SELECT COLUMN_TYPE,CHARACTER_SET_NAME,COLLATION_NAME FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=%s AND COLUMN_NAME=%s""",
        (table, column),
    ).one()
    kind = kind.decode() if isinstance(kind, bytes) else kind
    if not re.fullmatch(r"(?:var)?char\(\d+\)", kind, re.IGNORECASE) or not all(
        re.fullmatch(r"\w+", value or "") for value in (charset, collation)
    ):
        raise RuntimeError(f"Unexpected definition for {table}.{column}")
    return f"{kind} CHARACTER SET {charset} COLLATE {collation}"


def migrate(conn):
    if conn.exec_driver_sql(
        "SELECT version FROM schema_migrations WHERE version=%s", (VERSION,)
    ).first():
        return False
    user, exam = reference(conn, "users"), reference(conn, "exams")
    attempt, work = reference(conn, "attempts"), reference(conn, "task_submissions")
    session = reference(conn, "sessions", "digest")
    for statement in (
        f"""CREATE TABLE IF NOT EXISTS notifications (
          id CHAR(36) PRIMARY KEY,
          user_id {user} NOT NULL,
          kind VARCHAR(24) NOT NULL,
          title VARCHAR(255) NOT NULL,
          body VARCHAR(500) NOT NULL DEFAULT '',
          link VARCHAR(32) NOT NULL DEFAULT '',
          group_key VARCHAR(80),
          tally INT UNSIGNED NOT NULL DEFAULT 1,
          created_at DATETIME(6) NOT NULL,
          read_at DATETIME,
          INDEX notifications_inbox (user_id,created_at),
          INDEX notifications_unread (user_id,read_at),
          CONSTRAINT fk_notifications_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS notebook_entries (
          id CHAR(36) PRIMARY KEY,
          user_id {user} NOT NULL,
          title VARCHAR(200) NOT NULL,
          body TEXT NOT NULL,
          color VARCHAR(12) NOT NULL DEFAULT 'plain',
          pinned BOOLEAN NOT NULL DEFAULT FALSE,
          created_at DATETIME NOT NULL,
          updated_at DATETIME(6) NOT NULL,
          INDEX notebook_order (user_id,pinned,updated_at),
          CONSTRAINT fk_notebook_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS session_details (
          digest {session} PRIMARY KEY,
          created_at DATETIME NOT NULL,
          device VARCHAR(80) NOT NULL,
          CONSTRAINT fk_session_details FOREIGN KEY(digest) REFERENCES sessions(digest) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS password_resets (
          user_id {user} PRIMARY KEY,
          token_digest CHAR(64) NOT NULL UNIQUE,
          created_at DATETIME NOT NULL,
          expires_at DATETIME NOT NULL,
          CONSTRAINT fk_password_resets_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS exam_policies (
          exam_id {exam} PRIMARY KEY,
          closes_at BIGINT,
          held BOOLEAN NOT NULL DEFAULT FALSE,
          released_at DATETIME,
          watch_focus BOOLEAN NOT NULL DEFAULT FALSE,
          access_hash VARCHAR(100),
          CONSTRAINT fk_exam_policies FOREIGN KEY(exam_id) REFERENCES exams(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS attempt_signals (
          attempt_id {attempt} PRIMARY KEY,
          departures INT UNSIGNED NOT NULL,
          away_seconds INT UNSIGNED NOT NULL,
          CONSTRAINT fk_attempt_signals FOREIGN KEY(attempt_id) REFERENCES attempts(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS work_reviews (
          submission_id {work} PRIMARY KEY,
          score SMALLINT UNSIGNED NOT NULL,
          maximum SMALLINT UNSIGNED NOT NULL,
          feedback TEXT NOT NULL,
          reviewer VARCHAR(255) NOT NULL,
          reviewed_at DATETIME NOT NULL,
          CONSTRAINT fk_work_reviews FOREIGN KEY(submission_id) REFERENCES task_submissions(id) ON DELETE CASCADE
        )""",
    ):
        conn.exec_driver_sql(statement)
    conn.exec_driver_sql("INSERT INTO schema_migrations(version) VALUES(%s)", (VERSION,))
    return True


def upgrade():
    """Apply only the additive tables, from the administrator console."""
    with engine.connect() as conn:
        lock = conn.exec_driver_sql(
            "SELECT GET_LOCK(CONCAT('iris-schema-',DATABASE()),10)"
        ).scalar()
        if lock != 1:
            raise DatabaseUnavailable("Another schema migration is running")
        try:
            # Give up quickly rather than queue every other request behind this change.
            conn.exec_driver_sql("SET SESSION lock_wait_timeout=10")
            applied = migrate(conn)
            conn.commit()
            return applied
        finally:
            conn.exec_driver_sql("SET SESSION lock_wait_timeout=DEFAULT")
            conn.exec_driver_sql("SELECT RELEASE_LOCK(CONCAT('iris-schema-',DATABASE()))")
