"""Versioned, resumable normalization of the existing Iris schema.

Legacy identifiers that no longer have a parent are copied before their
foreign-key columns are made NULL. No historical rows are discarded.
"""
from collections import defaultdict
import json

VERSION = "2026-12-normalized-v1"
AUDIENCE_TABLES = ("exams", "tasks", "notes", "notices", "course_folders")

# Tables with legacy optional references use a preserved raw identifier.
RELATIONSHIPS = (
    ("exams", "owner_id", "users", "id", True),
    ("submissions", "exam_id", "exams", "id", True),
    ("attendance", "class_id", "classes", "id", True),
    ("grades", "class_id", "classes", "id", True),
    ("grades", "exam_id", "exams", "id", True),
    ("notes", "course_folder_id", "course_folders", "id", True),
    ("task_submissions", "task_id", "tasks", "id", True),
    ("exam_autosaves", "exam_id", "exams", "id", False),
    ("attempts", "exam_id", "exams", "id", True),
    ("attempts", "user_id", "users", "id", True),
    ("sessions", "user_id", "users", "id", False),
    ("google_identities", "user_id", "users", "id", False),
    ("class_members", "class_id", "classes", "id", False),
    ("users", "role", "roles", "code", False),
)


def columns(conn, table):
    return set(conn.exec_driver_sql(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=%s",
        (table,),
    ).scalars())


def constraint_exists(conn, table, name):
    return bool(conn.exec_driver_sql(
        "SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=%s AND CONSTRAINT_NAME=%s",
        (table, name),
    ).scalar())


def add_reference(conn, table, column, parent, key, nullable):
    name = f"fk_{table}_{column}"
    if constraint_exists(conn, table, name):
        return
    unknown = f"FROM {table} t LEFT JOIN {parent} p ON p.{key}=t.{column} WHERE t.{column} IS NOT NULL AND p.{key} IS NULL"
    count = conn.exec_driver_sql("SELECT COUNT(*) " + unknown).scalar()
    if count:
        if not nullable:
            raise RuntimeError(f"{table}.{column} has {count} unresolved required references; no rows deleted")
        legacy = f"legacy_{column}"
        if legacy not in columns(conn, table):
            conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {legacy} VARCHAR(255)")
        conn.exec_driver_sql(
            f"UPDATE {table} t LEFT JOIN {parent} p ON p.{key}=t.{column} "
            f"SET t.{legacy}=t.{column}, t.{column}=NULL "
            f"WHERE t.{column} IS NOT NULL AND p.{key} IS NULL"
        )
    conn.exec_driver_sql(
        f"ALTER TABLE {table} ADD CONSTRAINT {name} FOREIGN KEY ({column}) REFERENCES {parent}({key})"
    )


def normalize(conn):
    conn.exec_driver_sql(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)"
    )
    if conn.exec_driver_sql("SELECT version FROM schema_migrations WHERE version=%s", (VERSION,)).first():
        return

    conn.exec_driver_sql("CREATE TABLE IF NOT EXISTS roles (code VARCHAR(50) PRIMARY KEY, description VARCHAR(200) NOT NULL)")
    conn.exec_driver_sql("INSERT IGNORE INTO roles VALUES ('student','Learner'),('teacher','Approved educator')")

    for row in conn.exec_driver_sql("SELECT id,students FROM classes").mappings():
        for entry in json_entries(row["students"]):
            if isinstance(entry, dict):
                email = json_text(entry.get("email"), 254)
                if email and email.strip():
                    conn.exec_driver_sql(
                        """INSERT IGNORE INTO class_members(class_id,email) VALUES(%s,LOWER(TRIM(%s)))""",
                        (row["id"], email),
                    )

    # Existing email-based membership intentionally permits students who have
    # not registered. The class foreign key still enforces institutional scope.
    for table, column, parent, key, nullable in RELATIONSHIPS:
        add_reference(conn, table, column, parent, key, nullable)

    for table in AUDIENCE_TABLES:
        relation = table + "_class_targets"
        conn.exec_driver_sql(f"""CREATE TABLE IF NOT EXISTS {relation} (
          record_id VARCHAR(255) NOT NULL,
          class_key VARCHAR(255) NOT NULL,
          class_id VARCHAR(255),
          PRIMARY KEY(record_id,class_key),
          INDEX(class_id,record_id),
          CONSTRAINT fk_{table}_target_record FOREIGN KEY(record_id) REFERENCES {table}(id) ON DELETE CASCADE,
          CONSTRAINT fk_{table}_target_class FOREIGN KEY(class_id) REFERENCES classes(id)
        )""")
        # class_key retains the historical identifier when the class no longer exists.
        for row in conn.exec_driver_sql(f"SELECT id,target_classes FROM {table}").mappings():
            for item in json_entries(row["target_classes"]):
                target = json_text(item, 255)
                if target is None and item is not None:
                    raise RuntimeError(f"Invalid legacy class target for {table}; migration stopped")
                if target is not None:
                    conn.exec_driver_sql(
                        f"""INSERT IGNORE INTO {relation}(record_id,class_key,class_id)
                            VALUES(%s,%s,(SELECT id FROM classes WHERE id=%s))""",
                        (row["id"], target, target),
                    )
        for field in ("department", "year"):
            column = "target_" + field + "s"
            if column not in columns(conn, table):
                continue
            target_table = f"{table}_{field}_targets"
            conn.exec_driver_sql(f"""CREATE TABLE IF NOT EXISTS {target_table} (
              record_id VARCHAR(255) NOT NULL,
              target_value VARCHAR(255) NOT NULL,
              PRIMARY KEY(record_id,target_value),
              INDEX(target_value,record_id),
              CONSTRAINT fk_{table}_{field}_record FOREIGN KEY(record_id) REFERENCES {table}(id) ON DELETE CASCADE
            )""")
            for row in conn.exec_driver_sql(f"SELECT id,{column} FROM {table}").mappings():
                for item in json_entries(row[column]):
                    target = json_text(item, 255)
                    if target is None and item is not None:
                        raise RuntimeError(f"Invalid legacy {field} target for {table}; migration stopped")
                    if target is not None:
                        conn.exec_driver_sql(
                            f"INSERT IGNORE INTO {target_table}(record_id,target_value) VALUES(%s,%s)",
                            (row["id"], target),
                        )

    conn.exec_driver_sql("""CREATE TABLE IF NOT EXISTS assessment_correct_options (
        question_id CHAR(36) NOT NULL,
        position SMALLINT UNSIGNED NOT NULL,
        PRIMARY KEY(question_id,position),
        CONSTRAINT fk_correct_option FOREIGN KEY(question_id,position)
          REFERENCES assessment_options(question_id,position) ON DELETE CASCADE
    )""")
    for row in conn.exec_driver_sql("SELECT question_id,option_indexes FROM assessment_answer_keys").mappings():
        for item in json_entries(row["option_indexes"]):
            if isinstance(item, bool):
                continue
            try:
                position = int(item)
            except (TypeError, ValueError, OverflowError):
                continue
            if 0 <= position <= 65535:
                conn.exec_driver_sql(
                    """INSERT IGNORE INTO assessment_correct_options
                       SELECT question_id,position FROM assessment_options WHERE question_id=%s AND position=%s""",
                    (row["question_id"], position),
                )

    # Normalize per-question attempt responses while preserving the original
    # snapshots, especially legacy question IDs that predate relational questions.
    conn.exec_driver_sql("""CREATE TABLE IF NOT EXISTS attempt_answers (
        attempt_id CHAR(36) NOT NULL,
        question_key VARCHAR(255) NOT NULL,
        question_id CHAR(36),
        response JSON NOT NULL,
        PRIMARY KEY(attempt_id,question_key),
        INDEX(question_id),
        FOREIGN KEY(attempt_id) REFERENCES attempts(id) ON DELETE CASCADE,
        FOREIGN KEY(question_id) REFERENCES assessment_questions(id)
    )""")
    conn.exec_driver_sql("""CREATE TABLE IF NOT EXISTS attempt_review_flags (
        attempt_id CHAR(36) NOT NULL,
        question_key VARCHAR(255) NOT NULL,
        question_id CHAR(36),
        PRIMARY KEY(attempt_id,question_key),
        INDEX(question_id),
        FOREIGN KEY(attempt_id) REFERENCES attempts(id) ON DELETE CASCADE,
        FOREIGN KEY(question_id) REFERENCES assessment_questions(id)
    )""")
    for row in conn.exec_driver_sql("SELECT id,exam_id,answers,review_flags FROM attempts").mappings():
        answers = parse(row["answers"]) or {}
        flags = parse(row["review_flags"]) or []
        for question, response in answers.items():
            conn.exec_driver_sql("""INSERT IGNORE INTO attempt_answers
                SELECT %s,%s,(SELECT id FROM assessment_questions WHERE id=%s AND exam_id=%s),%s""",
                (row["id"],question,question,row["exam_id"],json.dumps(response)))
        for question in flags:
            conn.exec_driver_sql("""INSERT IGNORE INTO attempt_review_flags
                SELECT %s,%s,(SELECT id FROM assessment_questions WHERE id=%s AND exam_id=%s)""",
                (row["id"],question,question,row["exam_id"]))

    conn.exec_driver_sql("INSERT INTO schema_migrations(version) VALUES(%s)", (VERSION,))


def parse(value):
    return json.loads(value) if isinstance(value, str) else value


def json_entries(value):
    """Expand legacy arrays without relying on a database-specific JSON table function."""
    value = parse(value)
    return value if isinstance(value, list) else ([] if value is None else [value])


def json_text(value, limit):
    if value is None or isinstance(value, (dict, list)):
        return None
    text = value if isinstance(value, str) else json.dumps(value)
    return text if len(text) <= limit else None


def class_targets(db, table, key):
    if table not in AUDIENCE_TABLES:
        raise ValueError("Unknown audience table")
    return [r["class_key"] for r in db.all(
        f"SELECT class_key FROM {table}_class_targets WHERE record_id=%s ORDER BY class_key", key
    )]


def class_target_refs(db, table, key):
    if table not in AUDIENCE_TABLES:
        raise ValueError("Unknown audience table")
    # NULL represents a historical target that still needs reconciliation.
    # Keep it in the list so an unresolved target never becomes public.
    return [r["class_id"] for r in db.all(
        f"SELECT class_id FROM {table}_class_targets WHERE record_id=%s", key
    )]


def replace_class_targets(db, table, key, class_id):
    if table not in AUDIENCE_TABLES:
        raise ValueError("Unknown audience table")
    db.run(f"DELETE FROM {table}_class_targets WHERE record_id=%s", key)
    if class_id:
        db.run(f"INSERT INTO {table}_class_targets(record_id,class_key,class_id) VALUES(%s,%s,%s)",key,class_id,class_id)


def audience_by_record(db, table, field):
    if table not in AUDIENCE_TABLES or field not in ("class", "department", "year"):
        raise ValueError("Unknown audience field")
    column = "class_id" if field == "class" else "target_value"
    result = defaultdict(set)
    for item in db.all(f"SELECT record_id,{column} AS value FROM {table}_{field}_targets"):
        result[item["record_id"]].add(item["value"])
    return result


def read_attempt_answers(db, attempt_id):
    return {row["question_key"]:parse(row["response"]) for row in db.all(
        "SELECT question_key,response FROM attempt_answers WHERE attempt_id=%s",attempt_id
    )}


def read_attempt_flags(db, attempt_id):
    return [row["question_key"] for row in db.all(
        "SELECT question_key FROM attempt_review_flags WHERE attempt_id=%s ORDER BY question_key",attempt_id
    )]


def remove_keys(db, table, attempt_id, keys):
    if keys:
        marks = ",".join(["%s"] * len(keys))
        db.run(f"DELETE FROM {table} WHERE attempt_id=%s AND question_key IN ({marks})", attempt_id, *keys)


def replace_attempt_data(db, attempt, values, flags=None):
    """Store only what changed. Autosave runs while a student types, so each
    save costs a few statements however many questions the exam has."""
    key = attempt["id"]
    known = {row["id"] for row in db.all(
        "SELECT id FROM assessment_questions WHERE exam_id=%s", attempt["exam_id"]
    )}
    current = read_attempt_answers(db, key)
    changed = [
        (key, question, question if question in known else None, json.dumps(response))
        for question, response in values.items()
        if question not in current or current[question] != response or type(current[question]) is not type(response)
    ]
    remove_keys(db, "attempt_answers", key, [question for question in current if question not in values])
    if changed:
        db.conn.exec_driver_sql(
            """INSERT INTO attempt_answers(attempt_id,question_key,question_id,response) VALUES(%s,%s,%s,%s)
            ON DUPLICATE KEY UPDATE response=VALUES(response)""",
            changed,
        )
    if flags is not None:
        marked, wanted = set(read_attempt_flags(db, key)), set(flags)
        remove_keys(db, "attempt_review_flags", key, sorted(marked - wanted))
        added = [(key, question, question if question in known else None) for question in sorted(wanted - marked)]
        if added:
            db.conn.exec_driver_sql(
                "INSERT INTO attempt_review_flags(attempt_id,question_key,question_id) VALUES(%s,%s,%s)", added
            )
