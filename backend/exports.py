"""Spreadsheet-safe CSV downloads."""
import csv
import io
from urllib.parse import quote

from fastapi import Response


def cell(value):
    # A leading formula character would execute when opened in a spreadsheet.
    text = "" if value is None else str(value)
    return "'" + text if text.lstrip()[:1] in ("=", "+", "-", "@") or text[:1] in ("\t", "\r") else text


def csv_response(filename, header, rows):
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow([cell(value) for value in header])
    writer.writerows(
        [value if type(value) in (int, float) else cell(value) for value in row] for row in rows
    )
    return Response(
        "\ufeff" + out.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename*=UTF-8''" + quote(filename, safe="")},
    )
