"""Hazard limits shared by alerting, the wire format and the assistant."""
from typing import Any, Dict

VOLTAGE_ALARM_V = 5.0
TILT_ALARM_DEG = 15.0
# Used until a node's own warning depth is calibrated in Settings
DEFAULT_FLOOD_WARNING_CM = 15.0


def is_tilted(reading: Dict[str, Any]) -> bool:
    """True when the pole tilt switch reports the structure is no longer upright."""
    return reading.get("is_upright") is False
