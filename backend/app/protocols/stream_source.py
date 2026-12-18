"""
Single source of truth for which telemetry stream feeds the system.
Exactly one of serial or MQTT is ingested at any moment.
"""
import asyncio
import json
import logging
import os
from pathlib import Path
from typing import Optional

logger = logging.getLogger("protocols.stream")

SERIAL = "serial"
MQTT = "mqtt"
STREAMS = (SERIAL, MQTT)

DEFAULT_STATE_PATH = Path(__file__).resolve().parents[2] / "data" / "stream_source.json"


def stream_of(source: Optional[str]) -> Optional[str]:
    """Maps a packet's source tag ('SERIAL:COM3', 'MQTT:topic') to its stream."""
    tag = (source or "").split(":", 1)[0].strip().lower()
    return tag if tag in STREAMS else None


class StreamSelector:
    def __init__(self, path: Path = DEFAULT_STATE_PATH):
        self.path = path
        self._active: Optional[str] = None

    @property
    def active(self) -> str:
        if self._active is None:
            self._active = self._load()
        return self._active

    def accepts(self, source: Optional[str]) -> bool:
        return stream_of(source) == self.active

    def select(self, stream: str) -> str:
        if stream not in STREAMS:
            raise ValueError(f"Unknown telemetry stream '{stream}'. Use one of: {', '.join(STREAMS)}.")
        self._active = stream
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps({"stream": stream}), encoding="utf-8")
        except OSError as exc:
            logger.warning(f"Could not persist stream selection: {exc}")
        try:
            loop = asyncio.get_running_loop()
            from app.db.settings_repo import set_setting
            loop.create_task(set_setting("stream_source", {"stream": stream}))
        except RuntimeError:
            pass
        return stream

    async def load_from_db(self) -> str:
        from app.db.settings_repo import get_setting
        saved = await get_setting("stream_source")
        if saved and saved.get("stream") in STREAMS:
            self._active = saved["stream"]
        return self.active

    def reload(self):
        self._active = None

    def _load(self) -> str:
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8")).get("stream")
            if saved in STREAMS:
                return saved
        except (OSError, ValueError, AttributeError):
            pass
        configured = os.getenv("STREAM_SOURCE", SERIAL).strip().lower()
        return configured if configured in STREAMS else SERIAL


stream_selector = StreamSelector()
