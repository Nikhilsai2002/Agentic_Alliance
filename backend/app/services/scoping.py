"""Department scoping (F01): clinicians and coordinators with a department see only it."""
from sqlalchemy import Select

from app.models import Encounter, Role, User


def department_filter(user: User) -> int | None:
    if user.role in (Role.CLINICIAN, Role.COORDINATOR) and user.department_id:
        return user.department_id
    return None


def scope_encounters(stmt: Select, user: User) -> Select:
    dept = department_filter(user)
    return stmt.where(Encounter.department_id == dept) if dept else stmt


def can_see(user: User, enc: Encounter) -> bool:
    dept = department_filter(user)
    return dept is None or enc.department_id == dept
