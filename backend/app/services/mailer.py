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


def _smtp(s):
    ctx = ssl.create_default_context()
    if s.smtp_port == 465:
        return smtplib.SMTP_SSL(s.smtp_host, s.smtp_port, context=ctx, timeout=20)
    smtp = smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=20)
    smtp.starttls(context=ctx)
    return smtp


def send_many(messages: list[tuple[str, str, str, str | None]]) -> list[SendResult]:
    """Send (to, subject, text, html) messages over ONE SMTP connection (patient outreach).
    Same modes as send(); a failure on one message does not stop the others."""
    s = get_settings()
    mode = s.email_mode.lower()
    if mode != "smtp":
        return [send(*m) for m in messages]
    if not (s.smtp_user and s.smtp_password):
        return [SendResult(False, "FAILED", "SMTP is not configured (SMTP_USER / SMTP_PASSWORD)")
                for _ in messages]
    out: list[SendResult] = []
    try:
        with _smtp(s) as smtp:
            smtp.login(s.smtp_user, s.smtp_password)
            for to, subject, text, html in messages:
                try:
                    smtp.send_message(_message(to, subject, text, html))
                    log.info("email sent to=%s subject=%s", to, subject)
                    out.append(SendResult(True, "SENT"))
                except (smtplib.SMTPException, OSError) as exc:
                    out.append(SendResult(False, "FAILED",
                                          f"{type(exc).__name__}: {str(exc)[:200]}"))
    except smtplib.SMTPAuthenticationError:
        err = "SMTP login rejected: check SMTP_USER and the app password"
        out += [SendResult(False, "FAILED", err) for _ in messages[len(out):]]
    except (smtplib.SMTPException, OSError) as exc:
        err = f"{type(exc).__name__}: {str(exc)[:200]}"
        out += [SendResult(False, "FAILED", err) for _ in messages[len(out):]]
    return out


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
        with _smtp(s) as smtp:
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
