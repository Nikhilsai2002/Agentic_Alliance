"""Simulated laboratory feed (demo stand-in for the hospital's lab system / LIS).

When a patient is admitted, a lab report is generated from the values entered at admission
and attached to the stay, as a hospital lab system would deliver it. The report is the
document view of those same values; the risk model never reads it, so nothing is counted
twice and the report cannot contradict the score.

- HbA1c and max blood glucose follow the admission's categories (>8, >7, Norm; >300, >200,
  Norm). "Not measured" leaves the test off the report.
- Diagnoses (ICD-9) make the related tests abnormal: kidney -> creatinine/urea/eGFR,
  heart failure -> NT-proBNP, infection/pneumonia -> WBC/CRP, anaemia -> haemoglobin,
  liver -> ALT/AST/bilirubin, hyperglycaemic crisis -> bicarbonate, electrolyte -> sodium.
- Everything else is normal or near-normal for the patient's age and sex.
- Numbers are fixed per stay (seeded by the encounter id), so the report never changes.

Every report is labelled SIMULATED. In production this module is replaced by the real lab
interface (HL7/FHIR); the coordinator's manual upload remains for outside documents.

Backfill stays that have no simulated report yet:
    python -m app.services.lab_feed --dry-run
    python -m app.services.lab_feed
"""
from __future__ import annotations

import argparse
import hashlib
import logging
import random
import re
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.models import ClinicalReport, Encounter
from app.services import knowledge

log = logging.getLogger("careguard")

SOURCE_NAME = "Lab system (simulated)"
LAB_NAME = "CareGuard Hospital Laboratory"


# ------------------------------------------------------------------ values
@dataclass
class Test:
    panel: str
    name: str
    value: float
    unit: str
    low: float | None
    high: float | None
    decimals: int = 1
    ref_text: str | None = None

    @property
    def flag(self) -> str:
        if self.high is not None and self.value > self.high:
            return "H"
        if self.low is not None and self.value < self.low:
            return "L"
        return ""

    @property
    def shown(self) -> str:
        return f"{self.value:.{self.decimals}f}"

    @property
    def ref(self) -> str:
        if self.ref_text:
            return self.ref_text
        if self.low is not None and self.high is not None:
            return f"{self.low:g} - {self.high:g}"
        return f"< {self.high:g}" if self.high is not None else f">= {self.low:g}"


def _num(code: str | None) -> float | None:
    if not code or code[0] in "VvEe":
        return None
    try:
        return float(code)
    except ValueError:
        return None


def _conditions(enc: Encounter) -> set[str]:
    out: set[str] = set()
    for code in filter(None, [enc.diag_1, enc.diag_2, enc.diag_3]):
        x = _num(code)
        if x is None:
            continue
        whole = int(x)
        if whole == 428:
            out.add("heart_failure")
        if 390 <= x <= 459:
            out.add("circulatory")
        if 584 <= x <= 586 or whole in (403, 404) or 250.4 <= x < 250.5:
            out.add("kidney")
        if 480 <= x <= 487 or whole in (38, 682) or 995.91 <= x <= 995.92 or x == 599.0:
            out.add("infection")
        if 491 <= x <= 496:
            out.add("copd")
        if 280 <= x <= 285:
            out.add("anaemia")
        if 570 <= x <= 573:
            out.add("liver")
        if whole == 276:
            out.add("electrolyte")
        if 250.1 <= x < 250.4:
            out.add("hyperglycaemic_crisis")
    return out


def _age(enc: Encounter) -> int:
    m = re.match(r"\[(\d+)-(\d+)\)", enc.age or "")
    return (int(m.group(1)) + int(m.group(2))) // 2 if m else 60


def _egfr(creatinine: float, age: int, female: bool) -> float:
    """CKD-EPI 2021 (race-free) estimate, mL/min/1.73 m2."""
    k, a = (0.7, -0.241) if female else (0.9, -0.302)
    r = creatinine / k
    return 142 * min(r, 1) ** a * max(r, 1) ** -1.200 * 0.9938 ** age * (1.012 if female else 1)


def tests_for(enc: Encounter) -> list[Test]:
    rng = random.Random(int(hashlib.sha256(f"lab:{enc.id}".encode()).hexdigest()[:12], 16))
    u = rng.uniform
    cond = _conditions(enc)
    female = (enc.gender or "").lower() == "female"
    age = _age(enc)
    t: list[Test] = []

    # Diabetes control: straight from the admission categories
    a1c = {">8": (8.2, 11.4), ">7": (7.1, 7.9), "Norm": (4.8, 5.6)}.get(enc.A1Cresult or "")
    if a1c:
        t.append(Test("Diabetes", "HbA1c (glycated haemoglobin)", u(*a1c), "%", 4.0, 5.6,
                      ref_text="4.0 - 5.6"))
    glu = {">300": (305, 420), ">200": (205, 295), "Norm": (82, 138)}.get(enc.max_glu_serum or "")
    if glu:
        t.append(Test("Diabetes", "Blood glucose (highest this stay)", u(*glu), "mg/dL",
                      70, 140, decimals=0))

    # Kidney function
    lo_cr, hi_cr = (0.6, 1.1) if female else (0.7, 1.3)
    cr = u(1.9, 3.6) if "kidney" in cond else u(lo_cr + 0.05, hi_cr - 0.05)
    urea = u(32, 68) if "kidney" in cond else u(9, 19)
    t += [Test("Kidney function", "Creatinine", cr, "mg/dL", lo_cr, hi_cr, decimals=2),
          Test("Kidney function", "Urea (BUN)", urea, "mg/dL", 7, 20, decimals=0),
          Test("Kidney function", "eGFR (CKD-EPI 2021)", _egfr(cr, age, female),
               "mL/min/1.73m2", 60, None, decimals=0, ref_text=">= 60")]

    # Electrolytes
    na = u(126, 133) if "electrolyte" in cond else u(136, 144)
    k = u(5.3, 6.0) if "kidney" in cond else u(3.7, 4.9)
    t += [Test("Electrolytes", "Sodium", na, "mmol/L", 135, 145, decimals=0),
          Test("Electrolytes", "Potassium", k, "mmol/L", 3.5, 5.1)]
    if "hyperglycaemic_crisis" in cond:
        t.append(Test("Electrolytes", "Bicarbonate", u(10, 17), "mmol/L", 22, 29, decimals=0))

    # Blood count
    lo_hb, hi_hb = (12.0, 15.5) if female else (13.5, 17.5)
    hb = u(7.8, 10.4) if "anaemia" in cond else u(lo_hb + 0.3, hi_hb - 0.5)
    wbc = u(13.5, 19.0) if "infection" in cond else u(5.0, 9.8)
    t += [Test("Blood count", "Haemoglobin", hb, "g/dL", lo_hb, hi_hb),
          Test("Blood count", "White cell count", wbc, "x10^3/uL", 4.0, 11.0),
          Test("Blood count", "Platelets", u(170, 380), "x10^3/uL", 150, 410, decimals=0)]

    # Inflammation, heart, liver: only when the diagnosis calls for them
    if "infection" in cond or "copd" in cond:
        t.append(Test("Inflammation", "C-reactive protein (CRP)",
                      u(45, 180) if "infection" in cond else u(8, 30), "mg/L", None, 5,
                      decimals=0))
    if "circulatory" in cond:
        limit = 450 if age >= 75 else 125
        t.append(Test("Heart", "NT-proBNP", u(1800, 6500) if "heart_failure" in cond
                      else u(40, limit - 10), "pg/mL", None, limit, decimals=0))
    if "liver" in cond:
        t += [Test("Liver function", "ALT", u(95, 240), "U/L", 7, 56, decimals=0),
              Test("Liver function", "AST", u(80, 210), "U/L", 10, 40, decimals=0),
              Test("Liver function", "Total bilirubin", u(1.8, 4.2), "mg/dL", 0.1, 1.2)]
    return t


def _medicine_note(enc: Encounter) -> str | None:
    insulin = {"Up": "on insulin, dose increased", "Down": "on insulin, dose reduced",
               "Steady": "on insulin, unchanged"}.get(enc.insulin or "")
    bits = [insulin] if insulin else []
    if enc.diabetesMed == "Yes" and not insulin:
        bits.append("on oral diabetes medicine")
    if enc.change == "Ch":
        bits.append("diabetes medicines changed this stay")
    return "; ".join(bits) or None


# ------------------------------------------------------------------ text + PDF
def _header(enc: Encounter) -> list[tuple[str, str]]:
    p = enc.patient
    when = enc.admitted_at or clock.now()
    return [("Patient", p.full_name), ("MRN", p.mrn),
            ("Age / sex", f"{(enc.age or '').strip('[)') or '-'} years / {enc.gender or '-'}"),
            ("Stay", f"{enc.encounter_code or enc.id} · {enc.department.name if enc.department else ''}"),
            ("Collected", when.strftime("%d %b %Y, %H:%M")),
            ("Lab no.", f"LAB-{when:%y%m%d}-{enc.id:05d}")]


IDENTIFYING = {"Patient", "MRN", "Stay"}  # the stay code carries the MRN digits


def render_text(enc: Encounter, tests: list[Test]) -> str:
    """Text used for search, the report viewer and the AI. It carries no identifiers:
    report text is sent to the AI during evaluation. The PDF (the document) has them."""
    lines = [f"{LAB_NAME} - Laboratory report", "SIMULATED: generated from admission data for "
             "the demo; not a real patient result.", ""]
    lines += [f"{k}: {v}" for k, v in _header(enc) if k not in IDENTIFYING]
    panel = None
    for x in tests:
        if x.panel != panel:
            panel = x.panel
            lines += ["", panel.upper()]
        flag = f" [{x.flag}]" if x.flag else ""
        lines.append(f"- {x.name}: {x.shown} {x.unit}{flag} (reference {x.ref})")
    note = _medicine_note(enc)
    if note:
        lines += ["", f"Clinical details from admission: {note}."]
    abnormal = [x.name for x in tests if x.flag]
    lines += ["", "Abnormal results: " + (", ".join(abnormal) if abnormal else "none"),
              "", f"Source: {SOURCE_NAME}. H = above reference range, L = below."]
    return "\n".join(lines)


def _pdf_str(s: str) -> str:
    s = s.replace("·", "-").replace("–", "-").replace("≥", ">=")
    s = s.encode("latin-1", "replace").decode("latin-1")
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def render_pdf(enc: Encounter, tests: list[Test]) -> bytes:
    """One A4 page, built by hand (standard fonts only, no extra dependency)."""
    ops: list[str] = []

    def text(x, y, s, size=9.5, bold=False, rgb=(0.15, 0.2, 0.27)):
        ops.append(f"{rgb[0]} {rgb[1]} {rgb[2]} rg BT /{'F2' if bold else 'F1'} {size} Tf "
                   f"{x} {y} Td ({_pdf_str(s)}) Tj ET")

    def rule(y, x1=40, x2=555, grey=0.8):
        ops.append(f"{grey} G 0.6 w {x1} {y} m {x2} {y} l S")

    def band(y, h, grey=0.94):
        ops.append(f"{grey} g 40 {y} 515 {h} re f")

    teal = (0.02, 0.37, 0.33)
    text(40, 800, LAB_NAME, 15, True, teal)
    text(40, 784, "Laboratory report", 11, True)
    ops.append("0.86 0.15 0.15 rg 400 776 155 26 re f")
    text(410, 791, "SIMULATED - DEMO DATA", 9, True, (1, 1, 1))
    text(410, 780, "Not a real patient result", 7.5, False, (1, 1, 1))
    rule(768, grey=0.6)

    y = 750
    head = _header(enc)
    for i, (k, v) in enumerate(head):
        x = 40 if i % 2 == 0 else 310
        text(x, y, f"{k}:", 9, True)
        text(x + 62, y, v[:44], 9)
        if i % 2 == 1:
            y -= 15
    y -= 6
    rule(y)
    y -= 18
    cols = (40, 255, 340, 415)
    band(y - 4, 16, 0.9)
    for x, h in zip(cols, ("Test", "Result", "Units", "Reference range")):
        text(x + 4, y, h, 9, True)
    text(522, y, "Flag", 9, True)
    y -= 18

    panel = None
    for t in tests:
        if t.panel != panel:
            panel = t.panel
            y -= 4
            text(44, y, panel.upper(), 8.5, True, teal)
            y -= 14
        red = (0.75, 0.1, 0.1)
        colour = red if t.flag else (0.15, 0.2, 0.27)
        text(cols[0] + 4, y, t.name, 9.5)
        text(cols[1] + 4, y, t.shown, 9.5, bool(t.flag), colour)
        text(cols[2] + 4, y, t.unit, 9)
        text(cols[3] + 4, y, t.ref, 9)
        if t.flag:
            text(528, y, t.flag, 9.5, True, red)
        y -= 15
        rule(y + 10, grey=0.92)

    y -= 8
    note = _medicine_note(enc)
    if note:
        text(40, y, "Clinical details from admission:", 9, True)
        text(205, y, note, 9)
        y -= 16
    abnormal = [t.name for t in tests if t.flag]
    text(40, y, "Abnormal results:", 9, True)
    rows, cur = [], ""
    for name in abnormal or ["none"]:  # wrap at about 80 characters, between test names
        nxt = f"{cur}, {name}" if cur else name
        if cur and len(nxt) > 80:
            rows.append(cur + ",")
            nxt = name
        cur = nxt
    for row in rows + [cur]:
        text(130, y, row, 9)
        y -= 13
    rule(70, grey=0.6)
    text(40, 56, f"Source: {SOURCE_NAME}. Generated automatically from the admission record "
                 "for this demo.", 7.5, False, (0.4, 0.45, 0.5))
    text(40, 45, "H = above reference range, L = below. In production this report comes from "
                 "the hospital's laboratory information system.", 7.5, False, (0.4, 0.45, 0.5))

    stream = "\n".join(ops).encode("latin-1")
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
            b"/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
            b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold "
            b"/Encoding /WinAnsiEncoding >>"]
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return bytes(out)


# ------------------------------------------------------------------ attach
def existing(db: Session, enc: Encounter) -> ClinicalReport | None:
    return db.scalar(select(ClinicalReport).where(
        ClinicalReport.encounter_id == enc.id, ClinicalReport.kind == "lab",
        ClinicalReport.uploaded_by.is_(None)))


def is_simulated(r: ClinicalReport) -> bool:
    return r.kind == "lab" and r.uploaded_by is None


def attach(db: Session, enc: Encounter) -> ClinicalReport:
    """Generate and attach this stay's simulated lab report (once per stay)."""
    found = existing(db, enc)
    if found:
        return found
    tests = tests_for(enc)
    text = render_text(enc, tests)
    data = render_pdf(enc, tests)
    r = ClinicalReport(patient_id=enc.patient_id, encounter_id=enc.id, kind="lab",
                       filename=f"Lab report {enc.encounter_code or enc.id} (simulated).pdf",
                       content_type="application/pdf", size_bytes=len(data), data=data,
                       text=text, uploaded_by=None)
    db.add(r)
    db.flush()
    r.chunk_count = knowledge.index(db, "report", r.id, text, patient_id=enc.patient_id)
    return r


def attach_safely(db: Session, enc: Encounter) -> None:
    """Admission must never fail because the simulated lab report could not be made."""
    try:
        with db.begin_nested():
            attach(db, enc)
    except Exception:  # noqa: BLE001
        log.exception("simulated lab report failed for encounter %s", enc.id)


def main() -> None:
    from app.db import SessionLocal

    ap = argparse.ArgumentParser(description="Attach simulated lab reports to stays without one")
    ap.add_argument("--dry-run", action="store_true", help="only count, change nothing")
    args = ap.parse_args()
    with SessionLocal() as db:
        print(f"Database: {db.get_bind().url.render_as_string(hide_password=True)}")
        todo = [e for e in db.scalars(select(Encounter).order_by(Encounter.id))
                if existing(db, e) is None]
        print(f"Stays without a simulated lab report: {len(todo)}")
        if args.dry_run or not todo:
            return
        for e in todo:
            attach(db, e)
        db.commit()
        print(f"Attached {len(todo)} simulated lab reports.")


if __name__ == "__main__":
    main()
