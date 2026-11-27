"""Process-local runtime facts reported by /api/health."""
from dataclasses import dataclass
from datetime import datetime


@dataclass
class Runtime:
    rss_after_model_load_mb: float | None = None
    last_tick_at: datetime | None = None
    queue_depth: int | None = None


runtime = Runtime()
