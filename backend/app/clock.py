"""The only source of "now" in the application (spec §5 U35, §9.5).

Real UTC time plus a demo offset stored in the `sim_clock` table. Every
time-dependent path (outbox, SLA, overdue tasks, quiet hours, days since
discharge) must call :func:`now`. A test fails the build if the standard
library's current-time calls appear anywhere else in ``app/``.
"""
from __future__ import annotations

import datetime as _dt
import threading

_lock = threading.Lock()
_offset_seconds: float = 0.0


def _real_utc() -> _dt.datetime:
    return _dt.datetime.now(_dt.UTC)


def now() -> _dt.datetime:
    """Timezone-aware UTC 'now', including the simulated offset."""
    with _lock:
        offset = _offset_seconds
    return _real_utc() + _dt.timedelta(seconds=offset)


def real_now() -> _dt.datetime:
    """Wall-clock UTC without the demo offset (for logs and health only)."""
    return _real_utc()


def get_offset_seconds() -> float:
    with _lock:
        return _offset_seconds


def set_offset_seconds(value: float) -> None:
    global _offset_seconds
    with _lock:
        _offset_seconds = float(value)


def advance(seconds: float) -> float:
    global _offset_seconds
    with _lock:
        _offset_seconds += float(seconds)
        return _offset_seconds


def reset() -> None:
    set_offset_seconds(0.0)
