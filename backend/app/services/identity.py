"""Patient identity: match a returning patient by full name + Aadhaar number together.

The Aadhaar number is never stored or logged. We keep an HMAC-SHA256 fingerprint
(keyed with IDENTITY_PEPPER) for exact matching and the last 4 digits for display.
"""
from __future__ import annotations

import hashlib
import hmac
import re

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Patient

AADHAAR_RE = re.compile(r"^[2-9]\d{11}$")  # 12 digits; never starts with 0 or 1


def clean_aadhaar(raw: str | None) -> str | None:
    digits = re.sub(r"[\s-]", "", raw or "")
    return digits or None


def valid_aadhaar(digits: str | None) -> bool:
    return bool(digits and AADHAAR_RE.match(digits))


def fingerprint(digits: str) -> str:
    key = get_settings().identity_pepper.encode()
    return hmac.new(key, digits.encode(), hashlib.sha256).hexdigest()


def same_name(a: str | None, b: str | None) -> bool:
    norm = lambda s: " ".join((s or "").lower().replace(".", " ").split())  # noqa: E731
    return norm(a) == norm(b) != ""


def masked_name(name: str) -> str:
    return " ".join(w[0] + "•" * max(len(w) - 1, 2) for w in name.split())


def resolve(db: Session, full_name: str, aadhaar: str | None) -> tuple[Patient | None, dict]:
    """Return (existing patient or None, match info). Raises 409 when the Aadhaar number
    belongs to a different name (a typo or a wrong number, never a second patient)."""
    digits = clean_aadhaar(aadhaar)
    if not digits:
        return None, {"match": "no_aadhaar"}
    if not valid_aadhaar(digits):
        raise HTTPException(422, {"code": "bad_aadhaar",
                                  "message": "Aadhaar number must be 12 digits "
                                             "(it never starts with 0 or 1)"})
    p = db.scalar(select(Patient).where(Patient.aadhaar_hash == fingerprint(digits)))
    if not p:
        return None, {"match": "new", "aadhaar_last4": digits[-4:]}
    if not same_name(p.full_name, full_name):
        raise HTTPException(409, {"code": "aadhaar_name_mismatch",
                                  "message": f"This Aadhaar number is registered to "
                                             f"{masked_name(p.full_name)} ({p.mrn}). Check the "
                                             "name and the Aadhaar number."})
    return p, {"match": "existing", "aadhaar_last4": digits[-4:]}


def attach(p: Patient, aadhaar: str | None) -> None:
    digits = clean_aadhaar(aadhaar)
    if valid_aadhaar(digits) and not p.aadhaar_hash:
        p.aadhaar_hash, p.aadhaar_last4 = fingerprint(digits), digits[-4:]
