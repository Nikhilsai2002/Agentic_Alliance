"""Spec §9.5 / §13.1: no current-time call outside app/clock.py."""
import re
from datetime import timedelta
from pathlib import Path

from app import clock

APP_DIR = Path(__file__).resolve().parent.parent / "app"
FORBIDDEN = re.compile(
    r"datetime\.(now|utcnow|today)\s*\(|date\.today\s*\(|time\.time\s*\(|func\.now\s*\("
)


def test_no_now_outside_clock():
    offenders = []
    for path in APP_DIR.rglob("*.py"):
        if path.name == "clock.py":
            continue
        for i, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if FORBIDDEN.search(line):
                offenders.append(f"{path.relative_to(APP_DIR)}:{i}: {line.strip()}")
    assert not offenders, "Use app.clock.now():\n" + "\n".join(offenders)


def test_advance_moves_now_forward():
    before = clock.now()
    clock.advance(timedelta(days=7).total_seconds())
    assert clock.now() - before >= timedelta(days=7)
    clock.reset()
    assert clock.get_offset_seconds() == 0
