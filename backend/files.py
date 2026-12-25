"""Files and pictures sent as data addresses."""
from base64 import b64decode
from binascii import Error

from db import check


def image_type(content):
    for start, kind in ((b"\xff\xd8\xff", "image/jpeg"), (b"\x89PNG\r\n\x1a\n", "image/png"), (b"GIF8", "image/gif")):
        if content.startswith(start):
            return kind
    return "image/webp" if content[:4] == b"RIFF" and content[8:12] == b"WEBP" else None


def decode(value):
    header, _, body = value.partition(",")
    check(header.startswith("data:") and header.endswith(";base64") and body)
    try:
        content = b64decode(body, validate=True)
    except (Error, ValueError):
        check(False, 400, "Invalid file data")
    return content
