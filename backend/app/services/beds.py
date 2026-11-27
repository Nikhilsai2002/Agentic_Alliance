"""Automatic ward/bed allocation from live vacancies.

A department with a bed count has beds numbered 1..N, grouped into wards of
BEDS_PER_WARD ("Cardiology Ward 1" holds beds 1-10, "Ward 2" beds 11-20, ...).
A bed is occupied while an ADMITTED encounter in that department holds it, so a
discharge frees it at once. Departments without a bed count keep free-text wards/beds.
"""
from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Department, Encounter, EncounterStatus

BEDS_PER_WARD = 10


def ward_for(dept: Department, bed: int) -> str:
    return f"{dept.name} Ward {(bed - 1) // BEDS_PER_WARD + 1}"


def occupied(db: Session, dept: Department, exclude_encounter_id: int | None = None) -> dict:
    """{bed number (str): encounter} for current inpatients of the department."""
    q = select(Encounter).where(Encounter.department_id == dept.id,
                                Encounter.status == EncounterStatus.ADMITTED,
                                Encounter.bed_number.is_not(None))
    if exclude_encounter_id:
        q = q.where(Encounter.id != exclude_encounter_id)
    return {e.bed_number.strip(): e for e in db.scalars(q)}


def free_beds(db: Session, dept: Department, exclude_encounter_id: int | None = None) -> list[int]:
    if not dept.bed_count:
        return []
    taken = occupied(db, dept, exclude_encounter_id)
    return [n for n in range(1, dept.bed_count + 1) if str(n) not in taken]


def allocate(db: Session, dept: Department, bed: str | None, ward: str | None = None,
             exclude_encounter_id: int | None = None) -> tuple[str | None, str | None]:
    """Return (ward, bed). Empty bed -> auto-assigned next vacant bed from live occupancy."""
    bed = (bed or "").strip()
    taken = occupied(db, dept, exclude_encounter_id)
    if not dept.bed_count:
        if not bed and not (ward or "").strip():
            # Allocate next sequential bed number based on current department occupancy
            next_n = 1
            while str(next_n) in taken:
                next_n += 1
            return ward_for(dept, next_n), str(next_n)
        return (ward or None), (bed or None)
    free = free_beds(db, dept, exclude_encounter_id)
    if not bed:
        if not free:
            raise HTTPException(409, {"code": "no_free_beds",
                                      "message": f"{dept.name} has no free beds "
                                                 f"({dept.bed_count} of {dept.bed_count} occupied)"})
        return ward_for(dept, free[0]), str(free[0])
    if not bed.isdigit() or not 1 <= int(bed) <= dept.bed_count:
        raise HTTPException(422, {"code": "bad_bed",
                                  "message": f"Bed must be a number from 1 to {dept.bed_count} "
                                             f"in {dept.name}"})
    if int(bed) not in free:
        who = taken.get(str(int(bed)))
        raise HTTPException(409, {"code": "bed_occupied",
                                  "message": f"Bed {int(bed)} in {dept.name} is occupied"
                                             + (f" ({who.encounter_code})" if who else "")})
    return ward_for(dept, int(bed)), str(int(bed))


def summary(db: Session, dept: Department, exclude_encounter_id: int | None = None) -> dict:
    free = free_beds(db, dept, exclude_encounter_id)
    taken = occupied(db, dept, exclude_encounter_id)
    admitted_count = len(list(db.scalars(select(Encounter.id).where(
        Encounter.department_id == dept.id, Encounter.status == EncounterStatus.ADMITTED
    ))))
    if dept.bed_count:
        next_info = {"ward": ward_for(dept, free[0]), "bed": str(free[0])} if free else None
    else:
        next_n = 1
        while str(next_n) in taken:
            next_n += 1
        next_info = {"ward": ward_for(dept, next_n), "bed": str(next_n)}
    return {
        "department_id": dept.id, "department": dept.name, "bed_count": dept.bed_count,
        "automatic": bool(dept.bed_count), "free_count": len(free),
        "occupied_count": (dept.bed_count - len(free)) if dept.bed_count else admitted_count,
        "next": next_info,
        "free": [{"ward": ward_for(dept, n), "bed": str(n)} for n in free],
    }
