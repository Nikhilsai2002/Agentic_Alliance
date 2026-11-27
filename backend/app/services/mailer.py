"""Outgoing email. SMTP (Gmail with an app password) in production; console or memory in dev/tests.

Only delivery metadata is logged (EmailLog). Bodies are never stored or logged, because
account emails contain a temporary password.
"""
from __future__ import annotations

import logging
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import formataddr, make_msgid

from app.config import get_settings

log = logging.getLogger("careguard.mail")


@dataclass
class SendResult:
    ok: bool
    status: str  # SENT | LOGGED | FAILED
    error: str | None = None


# EMAIL_MODE=memory keeps messages here so tests can read them (never used in production)
OUTBOX: list[EmailMessage] = []


def _message(to: str, subject: str, text: str, html: str | None) -> EmailMessage:
    s = get_settings()
    msg = EmailMessage()
    msg["From"] = formataddr((s.mail_from_name, s.mail_from or s.smtp_user))
    msg["To"] = to
    msg["Subject"] = subject
    msg["Message-ID"] = make_msgid(domain="careguard.local")
    msg.set_content(text)
    if html:
        msg.add_alternative(html, subtype="html")
    return msg


def send(to: str, subject: str, text: str, html: str | None = None) -> SendResult:
    s = get_settings()
    mode = s.email_mode.lower()
    msg = _message(to, subject, text, html)
    if mode == "memory":
        OUTBOX.append(msg)
        return SendResult(True, "SENT")
    if mode == "console":
        # Dev only: shows the recipient and subject, never the body (it holds credentials)
        log.info("EMAIL (console mode, not sent) to=%s subject=%s", to, subject)
        return SendResult(True, "LOGGED")
    if mode == "disabled":
        return SendResult(False, "FAILED", "Email sending is disabled (EMAIL_MODE=disabled)")
    if not (s.smtp_user and s.smtp_password):
        return SendResult(False, "FAILED", "SMTP is not configured (SMTP_USER / SMTP_PASSWORD)")
    try:
        ctx = ssl.create_default_context()
        if s.smtp_port == 465:
            with smtplib.SMTP_SSL(s.smtp_host, s.smtp_port, context=ctx, timeout=20) as smtp:
                smtp.login(s.smtp_user, s.smtp_password)
                smtp.send_message(msg)
        else:
            with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=20) as smtp:
                smtp.starttls(context=ctx)
                smtp.login(s.smtp_user, s.smtp_password)
                smtp.send_message(msg)
        log.info("email sent to=%s subject=%s", to, subject)
        return SendResult(True, "SENT")
    except smtplib.SMTPAuthenticationError:
        return SendResult(False, "FAILED",
                          "SMTP login rejected: check SMTP_USER and the app password")
    except (smtplib.SMTPException, OSError) as exc:
        # Never include credentials; the exception text from smtplib does not contain them
        return SendResult(False, "FAILED", f"{type(exc).__name__}: {str(exc)[:200]}")
