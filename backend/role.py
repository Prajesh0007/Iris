import argparse

from db import Database, engine


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("role", choices=["student", "teacher"])
    parser.add_argument("email")
    args = parser.parse_args()
    with engine.begin() as conn:
        db = Database(conn)
        user = db.one(
            "SELECT id FROM users WHERE email=%s FOR UPDATE", args.email.strip().lower()
        )
        if not user:
            parser.error("Register this account before assigning access.")
        db.run("UPDATE users SET role=%s,approved=1 WHERE id=%s", args.role, user["id"])
        db.run("DELETE FROM sessions WHERE user_id=%s", user["id"])
    print("Access updated. Sign in again as", args.role)


if __name__ == "__main__":
    main()
