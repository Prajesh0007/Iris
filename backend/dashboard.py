"""How each person has arranged their Overview. It follows them to any device."""
from json import dumps

from fastapi import APIRouter
from pydantic import Field, StrictInt, model_validator

import features
from auth import User
from db import DB, Model, parse

router = APIRouter(prefix="/dashboard")


class Cell(Model):
    id: str = Field(pattern=r"^[a-z]{1,20}$")
    x: StrictInt = Field(ge=0, le=11)
    y: StrictInt = Field(ge=0, le=200)
    w: StrictInt = Field(ge=1, le=12)
    h: StrictInt = Field(ge=1, le=6)


class Layout(Model):
    cells: list[Cell] = Field(max_length=30)

    @model_validator(mode="after")
    def validate_cells(self):
        if any(cell.x + cell.w > 12 for cell in self.cells):
            raise ValueError("A card reaches past the edge of the board.")
        if len({cell.id for cell in self.cells}) < len(self.cells):
            raise ValueError("The same card is listed twice.")
        return self


@router.get("")
def layout(user: User, db: DB):
    features.require(db)
    row = db.one("SELECT cells FROM dashboard_layouts WHERE user_id=%s", user["id"])
    return {"cells": parse(row["cells"]) if row else None}


@router.put("", status_code=204)
def save(data: Layout, user: User, db: DB):
    features.require(db)
    db.run("REPLACE INTO dashboard_layouts(user_id,cells) VALUES(%s,%s)", user["id"], dumps([cell.model_dump() for cell in data.cells]))
