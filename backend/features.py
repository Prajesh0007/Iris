"""Additive "campus" schema: notifications, notebook, session details, password
links, assessment policies, coursework grading, code questions, live interviews,
photos, record owners, practice tests, retakes, the question bank, shared classes,
timetables, leave, discussions, grade weights, reminders, phone alerts, dashboard layouts,
question pictures, random papers, re-checks, two-step sign-in, removal requests, check-ins,
polls, project groups, comments on files, parents and the extra details of classes,
notices, resources and notes.

Every object here is a new table. Existing tables are never altered, so the
previous release keeps working against an upgraded database and this release
keeps working against a database that has not been upgraded yet.
"""
import re

from db import DatabaseUnavailable, check, engine

VERSION = "2026-12-campus-v7"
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
    question, group = reference(conn, "assessment_questions"), reference(conn, "classes")
    result = reference(conn, "submissions")
    task, notice, resource = reference(conn, "tasks"), reference(conn, "notices"), reference(conn, "notes")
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
        f"""CREATE TABLE IF NOT EXISTS question_code (
          question_id {question} PRIMARY KEY,
          language VARCHAR(12) NOT NULL,
          starter TEXT NOT NULL,
          tests JSON NOT NULL,
          CONSTRAINT fk_question_code FOREIGN KEY(question_id) REFERENCES assessment_questions(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS live_interviews (
          id CHAR(36) PRIMARY KEY,
          owner_id {user} NOT NULL,
          candidate_id {user} NOT NULL,
          title VARCHAR(200) NOT NULL,
          role VARCHAR(200) NOT NULL,
          starts_at DATETIME NOT NULL,
          minutes SMALLINT UNSIGNED NOT NULL,
          meeting_url VARCHAR(500) NOT NULL DEFAULT '',
          language VARCHAR(12),
          prompts JSON NOT NULL,
          state VARCHAR(12) NOT NULL DEFAULT 'scheduled',
          current_prompt SMALLINT UNSIGNED NOT NULL DEFAULT 0,
          editor VARCHAR(8) NOT NULL DEFAULT 'student',
          code MEDIUMTEXT NOT NULL,
          revision INT UNSIGNED NOT NULL DEFAULT 0,
          notes MEDIUMTEXT NOT NULL,
          scores JSON,
          feedback TEXT NOT NULL,
          shared BOOLEAN NOT NULL DEFAULT FALSE,
          started_at DATETIME,
          ended_at DATETIME,
          owner_seen DATETIME,
          candidate_seen DATETIME,
          INDEX live_owner (owner_id,starts_at),
          INDEX live_candidate (candidate_id,starts_at),
          CONSTRAINT fk_live_owner FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE,
          CONSTRAINT fk_live_candidate FOREIGN KEY(candidate_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS profile_photos (
          user_id {user} PRIMARY KEY,
          image MEDIUMBLOB NOT NULL,
          updated_at DATETIME(6) NOT NULL,
          CONSTRAINT fk_profile_photos FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS class_details (
          class_id {group} PRIMARY KEY,
          subject VARCHAR(120) NOT NULL DEFAULT '',
          section VARCHAR(40) NOT NULL DEFAULT '',
          room VARCHAR(80) NOT NULL DEFAULT '',
          term VARCHAR(80) NOT NULL DEFAULT '',
          starts_on DATE,
          ends_on DATE,
          description TEXT NOT NULL,
          minimum TINYINT UNSIGNED NOT NULL DEFAULT 75,
          CONSTRAINT fk_class_details FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS attendance_topics (
          class_id {group} NOT NULL,
          date VARCHAR(10) NOT NULL,
          period INT NOT NULL,
          topic VARCHAR(200) NOT NULL,
          PRIMARY KEY(class_id,date,period),
          CONSTRAINT fk_attendance_topics FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS task_details (
          task_id {task} PRIMARY KEY,
          kind VARCHAR(20) NOT NULL,
          maximum SMALLINT UNSIGNED NOT NULL,
          allow_late BOOLEAN NOT NULL,
          CONSTRAINT fk_task_details FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS notice_details (
          notice_id {notice} PRIMARY KEY,
          pinned BOOLEAN NOT NULL,
          expires_on DATE,
          image MEDIUMBLOB,
          CONSTRAINT fk_notice_details FOREIGN KEY(notice_id) REFERENCES notices(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS notice_reads (
          notice_id {notice} NOT NULL,
          user_id {user} NOT NULL,
          read_at DATETIME NOT NULL,
          PRIMARY KEY(notice_id,user_id),
          CONSTRAINT fk_notice_reads FOREIGN KEY(notice_id) REFERENCES notices(id) ON DELETE CASCADE,
          CONSTRAINT fk_notice_readers FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS resource_links (
          note_id {resource} PRIMARY KEY,
          url VARCHAR(1000) NOT NULL,
          CONSTRAINT fk_resource_links FOREIGN KEY(note_id) REFERENCES notes(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS saved_resources (
          user_id {user} NOT NULL,
          note_id {resource} NOT NULL,
          PRIMARY KEY(user_id,note_id),
          CONSTRAINT fk_saved_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
          CONSTRAINT fk_saved_resource FOREIGN KEY(note_id) REFERENCES notes(id) ON DELETE CASCADE
        )""",
        """CREATE TABLE IF NOT EXISTS notebook_progress (
          entry_id CHAR(36) PRIMARY KEY,
          subject VARCHAR(80) NOT NULL DEFAULT '',
          known INT UNSIGNED NOT NULL DEFAULT 0,
          missed INT UNSIGNED NOT NULL DEFAULT 0,
          last_known BOOLEAN,
          CONSTRAINT fk_notebook_progress FOREIGN KEY(entry_id) REFERENCES notebook_entries(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS record_owners (
          record_id CHAR(36) PRIMARY KEY,
          owner_id {user} NOT NULL,
          CONSTRAINT fk_record_owners FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS practice_papers (
          exam_id {exam} PRIMARY KEY,
          CONSTRAINT fk_practice_papers FOREIGN KEY(exam_id) REFERENCES exams(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS practice_results (
          id CHAR(36) PRIMARY KEY,
          exam_id {exam} NOT NULL,
          user_id {user} NOT NULL,
          score SMALLINT UNSIGNED NOT NULL,
          maximum SMALLINT UNSIGNED NOT NULL,
          taken_at DATETIME(6) NOT NULL,
          INDEX practice_history (exam_id,user_id,taken_at),
          CONSTRAINT fk_practice_exam FOREIGN KEY(exam_id) REFERENCES exams(id) ON DELETE CASCADE,
          CONSTRAINT fk_practice_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS exam_allowances (
          exam_id {exam} NOT NULL,
          user_id {user} NOT NULL,
          extra_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 0,
          open_until BIGINT,
          PRIMARY KEY(exam_id,user_id),
          CONSTRAINT fk_allowance_exam FOREIGN KEY(exam_id) REFERENCES exams(id) ON DELETE CASCADE,
          CONSTRAINT fk_allowance_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS replaced_submissions (
          submission_id {result} PRIMARY KEY,
          replaced_at DATETIME NOT NULL,
          CONSTRAINT fk_replaced_submissions FOREIGN KEY(submission_id) REFERENCES submissions(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS question_guides (
          question_id {question} PRIMARY KEY,
          parts JSON NOT NULL,
          CONSTRAINT fk_question_guides FOREIGN KEY(question_id) REFERENCES assessment_questions(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS question_bank (
          id CHAR(36) PRIMARY KEY,
          owner_id {user} NOT NULL,
          subject VARCHAR(200) NOT NULL,
          data JSON NOT NULL,
          created_at DATETIME(6) NOT NULL,
          INDEX question_bank_owner (owner_id,created_at),
          CONSTRAINT fk_question_bank FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        # A shared class lists its whole team, the first teacher included.
        f"""CREATE TABLE IF NOT EXISTS class_teachers (
          class_id {group} NOT NULL,
          user_id {user} NOT NULL,
          PRIMARY KEY(class_id,user_id),
          CONSTRAINT fk_class_teachers_class FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE,
          CONSTRAINT fk_class_teachers_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS class_codes (
          class_id {group} PRIMARY KEY,
          code CHAR(8) NOT NULL UNIQUE,
          CONSTRAINT fk_class_codes FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS timetable_slots (
          class_id {group} NOT NULL,
          weekday TINYINT UNSIGNED NOT NULL,
          period TINYINT UNSIGNED NOT NULL,
          starts CHAR(5) NOT NULL,
          ends CHAR(5) NOT NULL,
          room VARCHAR(80) NOT NULL DEFAULT '',
          PRIMARY KEY(class_id,weekday,period),
          CONSTRAINT fk_timetable_slots FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS leave_requests (
          id CHAR(36) PRIMARY KEY,
          student_id {user} NOT NULL,
          starts_on DATE NOT NULL,
          ends_on DATE NOT NULL,
          reason VARCHAR(1000) NOT NULL,
          image MEDIUMBLOB,
          state VARCHAR(10) NOT NULL DEFAULT 'pending',
          decided_by VARCHAR(255) NOT NULL DEFAULT '',
          note VARCHAR(500) NOT NULL DEFAULT '',
          created_at DATETIME(6) NOT NULL,
          INDEX leave_student (student_id,state,starts_on),
          CONSTRAINT fk_leave_requests FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS discussion_posts (
          id CHAR(36) PRIMARY KEY,
          topic VARCHAR(8) NOT NULL,
          record_id VARCHAR(255) NOT NULL,
          author_id {user} NOT NULL,
          body VARCHAR(2000) NOT NULL,
          created_at DATETIME(6) NOT NULL,
          INDEX discussion_thread (topic,record_id,created_at),
          CONSTRAINT fk_discussion_posts FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS grade_weights (
          class_id {group} PRIMARY KEY,
          exams TINYINT UNSIGNED NOT NULL,
          assignments TINYINT UNSIGNED NOT NULL,
          attendance TINYINT UNSIGNED NOT NULL,
          missing_zero BOOLEAN NOT NULL,
          CONSTRAINT fk_grade_weights FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE
        )""",
        # One row per record and due time, so moving a deadline reminds people again.
        """CREATE TABLE IF NOT EXISTS reminders (
          record_id VARCHAR(255) NOT NULL,
          due BIGINT NOT NULL,
          PRIMARY KEY(record_id,due)
        )""",
        f"""CREATE TABLE IF NOT EXISTS push_devices (
          digest CHAR(64) PRIMARY KEY,
          user_id {user} NOT NULL,
          endpoint VARCHAR(1000) NOT NULL,
          created_at DATETIME NOT NULL,
          INDEX push_devices_user (user_id),
          CONSTRAINT fk_push_devices FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS dashboard_layouts (
          user_id {user} PRIMARY KEY,
          cells JSON NOT NULL,
          CONSTRAINT fk_dashboard_layouts FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        """CREATE TABLE IF NOT EXISTS push_keys (
          id TINYINT PRIMARY KEY,
          private_key TEXT NOT NULL
        )""",
        # A picture, and the answers to matching, ordering and number questions.
        f"""CREATE TABLE IF NOT EXISTS question_extras (
          question_id {question} PRIMARY KEY,
          image MEDIUMBLOB,
          answer_key JSON,
          CONSTRAINT fk_question_extras FOREIGN KEY(question_id) REFERENCES assessment_questions(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS exam_draws (
          exam_id {exam} PRIMARY KEY,
          amount TINYINT UNSIGNED NOT NULL,
          CONSTRAINT fk_exam_draws FOREIGN KEY(exam_id) REFERENCES exams(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS rechecks (
          submission_id {result} PRIMARY KEY,
          message VARCHAR(1000) NOT NULL,
          reply VARCHAR(1000) NOT NULL DEFAULT '',
          asked_at DATETIME NOT NULL,
          answered_at DATETIME,
          CONSTRAINT fk_rechecks FOREIGN KEY(submission_id) REFERENCES submissions(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS two_step (
          user_id {user} PRIMARY KEY,
          secret CHAR(32) NOT NULL,
          confirmed BOOLEAN NOT NULL DEFAULT FALSE,
          last_step BIGINT NOT NULL DEFAULT 0,
          backup_codes JSON NOT NULL,
          CONSTRAINT fk_two_step FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS removal_requests (
          user_id {user} PRIMARY KEY,
          reason VARCHAR(500) NOT NULL,
          asked_at DATETIME NOT NULL,
          CONSTRAINT fk_removal_requests FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS checkins (
          id CHAR(36) PRIMARY KEY,
          class_id {group} NOT NULL,
          date VARCHAR(10) NOT NULL,
          period INT NOT NULL,
          secret CHAR(64) NOT NULL,
          closes_at BIGINT NOT NULL,
          UNIQUE(class_id,date,period),
          CONSTRAINT fk_checkins FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS checkin_marks (
          checkin_id CHAR(36) NOT NULL,
          user_id {user} NOT NULL,
          at DATETIME NOT NULL,
          PRIMARY KEY(checkin_id,user_id),
          CONSTRAINT fk_checkin_marks FOREIGN KEY(checkin_id) REFERENCES checkins(id) ON DELETE CASCADE,
          CONSTRAINT fk_checkin_people FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS polls (
          id CHAR(36) PRIMARY KEY,
          class_id {group} NOT NULL,
          owner_id {user} NOT NULL,
          question VARCHAR(300) NOT NULL,
          choices JSON NOT NULL,
          closed BOOLEAN NOT NULL DEFAULT FALSE,
          created_at DATETIME(6) NOT NULL,
          INDEX polls_by_class (class_id,created_at),
          CONSTRAINT fk_polls_class FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE,
          CONSTRAINT fk_polls_owner FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS poll_votes (
          poll_id CHAR(36) NOT NULL,
          user_id {user} NOT NULL,
          choice TINYINT UNSIGNED NOT NULL,
          PRIMARY KEY(poll_id,user_id),
          CONSTRAINT fk_poll_votes FOREIGN KEY(poll_id) REFERENCES polls(id) ON DELETE CASCADE,
          CONSTRAINT fk_poll_voters FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        # Members are kept by email, like class members, so they can be added before they register.
        f"""CREATE TABLE IF NOT EXISTS project_groups (
          task_id {task} NOT NULL,
          email VARCHAR(254) NOT NULL,
          name VARCHAR(80) NOT NULL,
          PRIMARY KEY(task_id,email),
          CONSTRAINT fk_project_groups FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS file_comments (
          id CHAR(36) PRIMARY KEY,
          submission_id {work} NOT NULL,
          author_id {user} NOT NULL,
          page SMALLINT UNSIGNED NOT NULL,
          x FLOAT NOT NULL,
          y FLOAT NOT NULL,
          body VARCHAR(1000) NOT NULL,
          created_at DATETIME(6) NOT NULL,
          INDEX file_comments_order (submission_id,created_at),
          CONSTRAINT fk_file_comments FOREIGN KEY(submission_id) REFERENCES task_submissions(id) ON DELETE CASCADE,
          CONSTRAINT fk_file_comment_author FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS family_links (
          parent_id {user} NOT NULL,
          student_id {user} NOT NULL,
          PRIMARY KEY(parent_id,student_id),
          CONSTRAINT fk_family_parent FOREIGN KEY(parent_id) REFERENCES users(id) ON DELETE CASCADE,
          CONSTRAINT fk_family_student FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        f"""CREATE TABLE IF NOT EXISTS family_invitations (
          token_digest CHAR(64) PRIMARY KEY,
          email VARCHAR(254) NOT NULL,
          student_id {user} NOT NULL,
          expires_at DATETIME NOT NULL,
          UNIQUE(email,student_id),
          CONSTRAINT fk_family_invitations FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        "INSERT IGNORE INTO roles VALUES('parent','Parent or guardian')",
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
