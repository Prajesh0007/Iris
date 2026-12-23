"""Outgoing email through any SMTP account. It stays off until SMTP_HOST and APP_URL are set."""
import logging
import smtplib
import ssl
from email.message import EmailMessage

from db import env

logger = logging.getLogger(__name__)


def enabled():
    # APP_URL is explicit because a link built from the request's Host header could be forged.
    return bool(env("SMTP_HOST") and env("APP_URL"))


def send(to, subject, text, fragment):
    """Email a private link. False means it was not sent, so the caller needs another way."""
    try:
        host, port = env("SMTP_HOST"), int(env("SMTP_PORT") or 465)
        message = EmailMessage()
        message["From"] = env("MAIL_FROM") or env("SMTP_USER")
        message["To"] = to
        message["Subject"] = subject
        message.set_content(f"{text}\n\n{env('APP_URL').rstrip('/')}/#{fragment}\n")
        tls = ssl.create_default_context()
        with (
            smtplib.SMTP_SSL(host, port, timeout=10, context=tls)
            if port == 465
            else smtplib.SMTP(host, port, timeout=10)
        ) as server:
            # Only a relay on this machine may be used without encryption.
            if port != 465 and host not in ("localhost", "127.0.0.1"):
                server.starttls(context=tls)
            if env("SMTP_USER"):
                server.login(env("SMTP_USER"), env("SMTP_PASSWORD") or "")
            server.send_message(message)
        return True
    except (OSError, ValueError) as exc:  # smtplib's own errors are OSErrors
        logger.error("Email could not be sent (%s)", type(exc).__name__)
        return False
