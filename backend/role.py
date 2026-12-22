import argparse

from db import Database, engine


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("role", choices=["student", "teacher", "admin"])
    parser.add_argument("email")
    args = parser.parse_args()
    with engine.begin() as conn:
        db = Database(conn)
        user = db.one(
            "SELECT id,password_hash FROM users WHERE email=%s FOR UPDATE", args.email.strip().lower()
        )
        if not user:
            parser.error("Register this account before assigning access.")
        if args.role == "admin" and not user["password_hash"]:
            parser.error("An administrator must have a password-based account.")
        db.run("UPDATE users SET role=%s,approved=1,suspended=0 WHERE id=%s", args.role, user["id"])
        db.run("DELETE FROM sessions WHERE user_id=%s", user["id"])
    print("Access updated. Sign in again as", args.role)


if __name__ == "__main__":
    main()
