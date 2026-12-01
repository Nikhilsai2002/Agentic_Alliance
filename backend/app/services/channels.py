"""Outbound patient messaging channels (CHANNEL_MODE).

- simulator       : nothing leaves the server; the message is recorded as sent (demo default)
- whatsapp_cloud  : Meta WhatsApp Cloud API. Business-initiated messages must use an
                    approved template (WHATSAPP_REMINDER_TEMPLATE) with body parameters.
- wa_me           : no API; returns a wa.me link the coordinator opens to send by hand
"""
from __future__ import annotations

import logging
import urllib.parse
import uuid
from dataclasses import dataclass

import httpx

from app.config import get_settings

log = logging.getLogger("careguard.channels")
AUTOMATIC = {"simulator", "whatsapp_cloud"}
LABELS = {"simulator": "WhatsApp (simulated: nothing leaves the server)",
          "whatsapp_cloud": "WhatsApp Cloud API", "wa_me": "WhatsApp links (send by hand)"}


@dataclass
class SendResult:
    status: str  # SENT | FAILED | LINK
    provider_message_id: str | None = None
    error: str | None = None
    link: str | None = None


class ChannelNotReady(RuntimeError):
    pass


def mode() -> str:
    m = get_settings().channel_mode
    return m if m in LABELS else "simulator"


def check_ready() -> None:
    s = get_settings()
    if mode() == "whatsapp_cloud" and not (s.whatsapp_token and s.whatsapp_phone_number_id):
        raise ChannelNotReady("WhatsApp Cloud API is selected but WHATSAPP_TOKEN or "
                              "WHATSAPP_PHONE_NUMBER_ID is not set")


def digits(phone: str) -> str:
    return "".join(ch for ch in phone if ch.isdigit())


def send_reminder(phone: str, text: str, params: list[str], language: str) -> SendResult:
    """Send one reminder. `text` is the full message; `params` fill the approved template."""
    m = mode()
    if m == "simulator":
        return SendResult("SENT", f"sim-out-{uuid.uuid4().hex[:16]}")
    if m == "wa_me":
        return SendResult("LINK", f"wame-{uuid.uuid4().hex[:14]}",
                          link=f"https://wa.me/{digits(phone)}?text={urllib.parse.quote(text)}")
    s = get_settings()
    version = s.whatsapp_api_version or "v21.0"
    body = {
        "messaging_product": "whatsapp", "to": digits(phone), "type": "template",
        "template": {"name": s.whatsapp_reminder_template,
                     "language": {"code": language if language in ("en", "hi")
                                  else s.whatsapp_template_language},
                     "components": [{"type": "body", "parameters": [
                         {"type": "text", "text": p} for p in params]}]},
    }
    try:
        r = httpx.post(f"https://graph.facebook.com/{version}/{s.whatsapp_phone_number_id}/messages",
                       headers={"Authorization": f"Bearer {s.whatsapp_token}"}, json=body,
                       timeout=15)
    except httpx.HTTPError as exc:
        return SendResult("FAILED", error=f"network error: {type(exc).__name__}")
    if r.status_code != 200:
        log.warning("WhatsApp Cloud API returned HTTP %s", r.status_code)
        try:
            msg = r.json().get("error", {}).get("message", "")[:200]
        except ValueError:
            msg = ""
        return SendResult("FAILED", error=f"HTTP {r.status_code} {msg}".strip())
    try:
        return SendResult("SENT", r.json()["messages"][0]["id"])
    except (KeyError, IndexError, ValueError):
        return SendResult("FAILED", error="unexpected response from WhatsApp")
