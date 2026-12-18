import logging
from typing import Dict, Any, List, Optional

from app.core.hazards import (
    DEFAULT_FLOOD_WARNING_CM,
    FIRE_COMBUSTION_ALARM_INDEX,
    FIRE_TEMPERATURE_ALARM_C,
    HUMIDITY_WARNING_PCT,
    MQ2_COMBUSTIBLE_ALARM_PPM,
    MQ135_AIR_QUALITY_ALARM_PPM,
    MQ136_H2S_ALARM_PPM,
    MQ7_CO_ALARM_PPM,
    TEMPERATURE_WARNING_C,
    TILT_ALARM_DEG,
    VOLTAGE_ALARM_V,
    is_tilted,
)

logger = logging.getLogger("analytics.fusion")



class MultiSensorFusionEngine:
    """Fuses multi-modal telemetry streams to assess composite hazard indices."""

    def __init__(self):
        # Consecutive readings per pole, so a single noisy sample raises nothing
        self._tilt_counters: Dict[int, int] = {}
        self._flood_counters: Dict[int, int] = {}

    @staticmethod
    def compute_fire_combustion_index(
        temperature: Optional[float],
        mq7_co: Optional[float],
        mq2_combustible: Optional[float],
    ) -> Optional[float]:
        """Composite indicator using the NIRIKSHA thermal and combustible-gas limits."""
        if temperature is None and mq7_co is None and mq2_combustible is None:
            return None
        score = 0.0
        if temperature is not None and temperature > 35.0:
            score += min(50.0, ((temperature - 35.0) / 25.0) * 50.0)
        if mq7_co is not None and mq7_co > 20.0:
            score += min(35.0, ((mq7_co - 20.0) / 30.0) * 35.0)
        if mq2_combustible is not None and mq2_combustible > MQ2_COMBUSTIBLE_ALARM_PPM:
            score += min(25.0, ((mq2_combustible - MQ2_COMBUSTIBLE_ALARM_PPM) / 40.0) * 25.0)
        return min(100.0, round(score, 1))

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
        temperature = packet.get("temperature")
        humidity = packet.get("humidity")
        mq2 = packet.get("mq2")
        mq7 = packet.get("mq7")
        mq135 = packet.get("mq135")
        mq136 = packet.get("mq136")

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
        tilt_angle = packet.get("tilt_angle")
        angle_tilted = tilt_angle is not None and tilt_angle >= TILT_ALARM_DEG
        if is_tilted(packet) or angle_tilted:
            self._tilt_counters[pole_id] = self._tilt_counters.get(pole_id, 0) + 1
            if self._tilt_counters[pole_id] >= 2:
                alert_type = "landslide_tilt" if angle_tilted else "tilt_collapse"
                alerts_to_raise.append({
                    "pole_id": pole_id,
                    "alert_type": alert_type,
                    "severity": "critical",
                    "title": "Structural Tilt Hazard" if not angle_tilted else f"Structural Tilt Hazard ({tilt_angle:.1f}°)",
                    "description": "Sustained pole inclination breach confirmed across consecutive packets.",
                    "trigger_value": float(tilt_angle) if angle_tilted else None,
                    "unit": "°" if angle_tilted else "",
                })
        else:
            self._tilt_counters[pole_id] = 0

        # 3. Fire and atmospheric hazards
        fire_index = self.compute_fire_combustion_index(temperature, mq7, mq2)
        packet["fire_combustion_index"] = fire_index
        if (
            (fire_index is not None and fire_index >= FIRE_COMBUSTION_ALARM_INDEX)
            or (temperature is not None and temperature >= FIRE_TEMPERATURE_ALARM_C)
        ):
            trigger = temperature if temperature is not None else fire_index
            unit = "°C" if temperature is not None else "%"
            alerts_to_raise.append({
                "pole_id": pole_id,
                "alert_type": "fire_emergency",
                "severity": "critical",
                "title": f"Fire Emergency ({trigger:.1f}{unit} | Index: {fire_index}%)",
                "description": "Thermal and combustible-gas readings crossed the configured fire emergency limit.",
                "trigger_value": float(trigger),
                "unit": unit,
            })
        elif temperature is not None and temperature > TEMPERATURE_WARNING_C:
            alerts_to_raise.append({
                "pole_id": pole_id,
                "alert_type": "high_temperature",
                "severity": "warning",
                "title": f"High Temperature ({temperature:.1f}°C)",
                "description": f"Temperature exceeded the {TEMPERATURE_WARNING_C:.0f}°C warning limit.",
                "trigger_value": float(temperature),
                "unit": "°C",
            })
        if humidity is not None and humidity > HUMIDITY_WARNING_PCT:
            alerts_to_raise.append({
                "pole_id": pole_id,
                "alert_type": "high_humidity",
                "severity": "warning",
                "title": f"High Humidity ({humidity:.1f}%)",
                "description": f"Humidity exceeded the {HUMIDITY_WARNING_PCT:.0f}% warning limit.",
                "trigger_value": float(humidity),
                "unit": "%",
            })
        for value, limit, alert_type, title, description, severity in (
            (mq7, MQ7_CO_ALARM_PPM, "gas_mq7", "Carbon Monoxide Hazard", "CO reading exceeded its alarm limit.", "critical"),
            (mq135, MQ135_AIR_QUALITY_ALARM_PPM, "gas_mq135", "Air Quality Hazard", "Air-quality reading exceeded its warning limit.", "warning"),
            (mq136, MQ136_H2S_ALARM_PPM, "gas_mq136", "Hydrogen Sulfide Hazard", "H2S reading exceeded its warning limit.", "warning"),
        ):
            if value is not None and value > limit:
                alerts_to_raise.append({
                    "pole_id": pole_id,
                    "alert_type": alert_type,
                    "severity": severity,
                    "title": f"{title} ({value:.1f} ppm)",
                    "description": description,
                    "trigger_value": float(value),
                    "unit": "ppm",
                })

        # 4. Water level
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
