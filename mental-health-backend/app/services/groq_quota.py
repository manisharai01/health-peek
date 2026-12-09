"""
Groq's free tier limits each model separately (requests and tokens per minute and per day). When one
model's quota is used up, Groq answers 429 with a Retry-After header: that model is skipped until then
and the next configured model is used, so the companion and voice keep working for everyone.
"""
import re
import time
from typing import Dict, Iterable, List, Optional


def retry_after_seconds(value: Optional[str], default: float = 60.0) -> float:
    """Seconds from a Retry-After header ("7", "7.5", "7.5s"), kept between 10 s and an hour."""
    match = re.match(r"\s*(\d+(?:\.\d+)?)", value or "")
    seconds = float(match.group(1)) if match else default
    return min(max(seconds, 10.0), 3600.0)


class ModelCooldown:
    def __init__(self):
        self._until: Dict[str, float] = {}

    def available(self, models: Iterable[str]) -> List[str]:
        """The configured models in order (blanks and repeats dropped) that aren't paused."""
        now = time.monotonic()
        result: List[str] = []
        for model in models:
            model = (model or "").strip()
            if model and model not in result and self._until.get(model, 0.0) <= now:
                result.append(model)
        return result

    def pause(self, model: str, retry_after: Optional[str]) -> float:
        """Skip `model` for as long as Groq asked; returns the seconds."""
        seconds = retry_after_seconds(retry_after)
        self._until[model] = time.monotonic() + seconds
        return seconds

    def reset(self) -> None:
        self._until.clear()
