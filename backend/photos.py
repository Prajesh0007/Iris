"""One photo per person, shown beside their name to the people who teach them."""
from fastapi import APIRouter, Response
from pydantic import Field

import features
from auth import Account
from campus import decode
from db import DB, Model, check

router = APIRouter(prefix="/photos")
LIMIT = 200_000


class Photo(Model):
    data: str = Field(max_length=300_000)


@router.post("/me", status_code=204)
def save(data: Photo, user: Account, db: DB):
    features.require(db)
    image = decode(data.data)
    # The browser redraws the picture as a small JPEG first, which also drops its location data.
    check(image.startswith(b"\xff\xd8\xff"), 400, "Choose a photo.")
    check(len(image) <= LIMIT, 413, "Choose a smaller photo.")
    db.run(
        """INSERT INTO profile_photos(user_id,image,updated_at) VALUES(%s,%s,UTC_TIMESTAMP(6))
        ON DUPLICATE KEY UPDATE image=VALUES(image),updated_at=VALUES(updated_at)""",
        user["id"], image,
    )


@router.delete("/me", status_code=204)
def remove(user: Account, db: DB):
    features.require(db)
    db.run("DELETE FROM profile_photos WHERE user_id=%s", user["id"])


def scope(user):
    """Everyone sees their own photo. Teachers see students in a class, administrators see everyone."""
    if user["role"] == "admin":
        return "1=1", ()
    own = "p.user_id=%s"
    if user["role"] == "teacher":
        own += " OR (u.role='student' AND EXISTS(SELECT 1 FROM class_members m WHERE m.email=u.email))"
    return f"({own})", (user["id"],)


@router.get("")
def directory(user: Account, db: DB):
    """Photo addresses by email. The version changes with the photo, so browsers can keep a copy."""
    if not features.ready(db):
        return {}
    condition, params = scope(user)
    return {
        row["email"].lower(): f"/api/photos/{row['user_id']}?v={int(row['updated_at'].timestamp() * 1000)}"
        for row in db.all(
            f"SELECT p.user_id,u.email,p.updated_at FROM profile_photos p JOIN users u ON u.id=p.user_id WHERE {condition} LIMIT 5000",
            *params,
        )
    }


@router.get("/{key}")
def show(key: str, user: Account, db: DB):
    features.require(db)
    condition, params = scope(user)
    row = db.one(
        f"SELECT p.image FROM profile_photos p JOIN users u ON u.id=p.user_id WHERE p.user_id=%s AND {condition}",
        key, *params,
    )
    check(row, 404, "Photo not found.")
    return Response(row["image"], media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})
