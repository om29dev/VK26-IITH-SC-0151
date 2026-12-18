"""
Alerts that could not be stored still have to reach the operator.

When PostgreSQL is down (or too slow) an alert is broadcast unsaved, with
`id: null` and `persisted: false`. This gate stops the same hazard from being
re-announced on every packet: a pole/type/stream is latched once announced and
released when a packet from that pole no longer raises it.
"""
import datetime
from typing import Any, Dict, Iterable, Optional, Set, Tuple

Key = Tuple[int, str, Optional[str]]


class UnsavedAlertGate:
    def __init__(self):
        self._latched: Set[Key] = set()

    def admit(self, hazard: Dict[str, Any], stream: Optional[str]) -> Optional[Dict[str, Any]]:
        """The alert to broadcast, or None when this hazard was already announced."""
        key = (int(hazard["pole_id"]), hazard["alert_type"], stream)
        if key in self._latched:
            return None
        self._latched.add(key)
        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        return {
            "id": None,
            "pole_id": key[0],
            "alert_type": key[1],
            "severity": hazard["severity"],
            "title": hazard["title"],
            "description": hazard["description"],
            "trigger_value": hazard.get("trigger_value"),
            "unit": hazard.get("unit", ""),
            "status": "UNRESOLVED",
            "assigned_to": None,
            "triggered_at": now,
            "updated_at": now,
            "source": stream,
            "persisted": False,
        }

    def settle(self, pole_id: int, raised_types: Iterable[str], stream: Optional[str]):
        """Releases the latches of hazards this pole no longer reports."""
        still = set(raised_types)
        self._latched = {
            key for key in self._latched
            if key[0] != pole_id or key[2] != stream or key[1] in still
        }

    def mark(self, hazard: Dict[str, Any], stream: Optional[str]):
        """Records a hazard announced through the database, so an outage does not repeat it."""
        self._latched.add((int(hazard["pole_id"]), hazard["alert_type"], stream))

    def is_latched(self, pole_id: int, alert_type: str, stream: Optional[str]) -> bool:
        return (pole_id, alert_type, stream) in self._latched

    def reset(self):
        self._latched.clear()
