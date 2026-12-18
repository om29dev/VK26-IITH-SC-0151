import logging
from typing import Dict, Any, List, Optional

from app.core.hazards import DEFAULT_FLOOD_WARNING_CM, VOLTAGE_ALARM_V, is_tilted

logger = logging.getLogger("analytics.fusion")



class MultiSensorFusionEngine:
    """Fuses multi-modal telemetry streams to assess composite hazard indices."""

    def __init__(self):
        # Consecutive readings per pole, so a single noisy sample raises nothing
        self._tilt_counters: Dict[int, int] = {}
        self._flood_counters: Dict[int, int] = {}

    def compute_electrocution_risk(
        self,
        voltage: Optional[float],
        water_depth: Optional[float],
    ) -> float:
        """Electrocution danger index (0.0 to 100.0), the same rule for every pole."""
        if voltage is None or voltage <= 0:
            return 0.0

        # 0V -> 0, 5V -> 70, above ~7V -> 100
        v_score = min(100.0, (voltage / VOLTAGE_ALARM_V) * 70.0)

        # Submersion multiplier: standing water increases conductive contact surface area
        if water_depth is not None and water_depth > 0:
            depth_factor = min(1.5, 1.0 + (water_depth / 200.0))
            return min(100.0, round(v_score * depth_factor, 1))

        return round(v_score, 1)

    def evaluate_hazards(
        self,
        packet: Dict[str, Any],
        flood_warning_cm: Optional[float] = None,
    ) -> List[Dict[str, Any]]:
        """
        Voltage and tilt are critical; rising water is a warning only.
        Returns alert definitions ready for persistence and the Assign -> Track -> Resolve workflow.
        """
        pole_id = int(packet.get("pole_id", 1))
        alerts_to_raise: List[Dict[str, Any]] = []

        volt = packet.get("voltage")
        depth = packet.get("water_depth")

        # 1. Electrical safety
        elec_risk = self.compute_electrocution_risk(volt, depth)
        packet["electrocution_risk_index"] = elec_risk
        if volt is not None and (volt > VOLTAGE_ALARM_V or elec_risk >= 70.0):
            alerts_to_raise.append({
                "pole_id": pole_id,
                "alert_type": "voltage_surge",
                "severity": "critical",
                "title": f"Voltage Hazard ({volt:.1f}V | Index: {elec_risk}%)",
                "description": (
                    f"Voltage reading reached the {VOLTAGE_ALARM_V:.0f}V alarm limit. "
                    "A reading below the limit does not prove the water is safe."
                ),
                "trigger_value": float(volt),
                "unit": "V",
            })

        # 2. Structural Tilt Detection (SW-520D / mercury tilt switch)
        if is_tilted(packet):
            self._tilt_counters[pole_id] = self._tilt_counters.get(pole_id, 0) + 1
            if self._tilt_counters[pole_id] >= 2:
                alerts_to_raise.append({
                    "pole_id": pole_id,
                    "alert_type": "tilt_collapse",
                    "severity": "critical",
                    "title": "Structural Tilt Hazard",
                    "description": "Sustained pole inclination breach confirmed across consecutive packets.",
                    "trigger_value": None,
                    "unit": "",
                })
        else:
            self._tilt_counters[pole_id] = 0

        # 3. Water level
        limit = flood_warning_cm if flood_warning_cm is not None else DEFAULT_FLOOD_WARNING_CM
        if depth is not None and depth >= limit:
            self._flood_counters[pole_id] = self._flood_counters.get(pole_id, 0) + 1
            if self._flood_counters[pole_id] >= 2:
                alerts_to_raise.append({
                    "pole_id": pole_id,
                    "alert_type": "flood_level",
                    "severity": "warning",
                    "title": f"Water Level High ({depth:.1f}cm)",
                    "description": f"Water depth reached the {limit:.0f}cm warning limit.",
                    "trigger_value": float(depth),
                    "unit": "cm",
                })
        else:
            self._flood_counters[pole_id] = 0

        return alerts_to_raise
