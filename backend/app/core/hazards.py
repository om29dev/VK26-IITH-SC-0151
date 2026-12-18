"""Hazard limits shared by alerting, the wire format and the assistant."""
from typing import Any, Dict

VOLTAGE_ALARM_V = 5.0
TILT_ALARM_DEG = 15.0
TEMPERATURE_WARNING_C = 45.0
FIRE_TEMPERATURE_ALARM_C = 60.0
FIRE_COMBUSTION_ALARM_INDEX = 75.0
HUMIDITY_WARNING_PCT = 85.0
MQ7_CO_ALARM_PPM = 50.0
MQ2_COMBUSTIBLE_ALARM_PPM = 30.0
MQ135_AIR_QUALITY_ALARM_PPM = 150.0
MQ136_H2S_ALARM_PPM = 15.0
# Used until a node's own warning depth is calibrated in Settings
DEFAULT_FLOOD_WARNING_CM = 15.0


def is_tilted(reading: Dict[str, Any]) -> bool:
    """True when the pole tilt switch reports the structure is no longer upright."""
    return reading.get("is_upright") is False
