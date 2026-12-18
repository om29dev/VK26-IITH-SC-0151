"""
Settings the operator changes at run time (the MQTT broker) and that must
survive a restart. They sit next to the stream choice in backend/data/, so the
backend still starts with them when PostgreSQL is down. `.env` keeps the
defaults; a saved value here wins over it.
"""
import json
import logging
import os
import tempfile
from pathlib import Path
from typing import Any, Dict

logger = logging.getLogger("core.runtime_settings")

DEFAULT_PATH = Path(__file__).resolve().parents[2] / "data" / "runtime_settings.json"


class RuntimeSettingsStore:
    def __init__(self, path: Path = DEFAULT_PATH):
        self.path = path

    def load(self, section: str) -> Dict[str, Any]:
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8")).get(section)
        except FileNotFoundError:
            return {}
        except (OSError, ValueError, AttributeError) as exc:
            logger.warning(f"Ignoring unreadable saved settings in {self.path}: {exc}")
            return {}
        return saved if isinstance(saved, dict) else {}

    def save(self, section: str, values: Dict[str, Any]) -> bool:
        try:
            current = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(current, dict):
                current = {}
        except (OSError, ValueError):
            current = {}
        current[section] = values
        tmp = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            # Write then rename, so a crash mid-write never leaves half a file
            fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".runtime_settings.")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(current, f, indent=2)
            os.replace(tmp, self.path)
            return True
        except OSError as exc:
            logger.warning(f"Could not save {section} settings: {exc}")
            if tmp and os.path.exists(tmp):
                os.remove(tmp)
            return False


runtime_settings = RuntimeSettingsStore()
