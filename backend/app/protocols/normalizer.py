import time
import logging
import math
from typing import Any, Dict
from app.analytics.tilt_kinematics import compute_tilt_angles

logger = logging.getLogger("protocols.normalizer")


def _number(data: Dict[str, Any], key: str, *aliases: str):
    for candidate in (key, *aliases):
        value = data.get(candidate)
        if value is None:
            continue
        if isinstance(value, bool):
            logger.warning("Ignoring non-numeric %s telemetry value", candidate)
            return None
        try:
            number = float(value)
        except (TypeError, ValueError):
            logger.warning("Ignoring non-numeric %s telemetry value", candidate)
            return None
        if not math.isfinite(number):
            logger.warning("Ignoring non-finite %s telemetry value", candidate)
            return None
        return number
    return None


def normalize_mesh_packet(data: Dict[str, Any], source: str, seq: int = 1) -> Dict[str, Any]:
    """
    Turns a raw serial or MQTT message into the flat internal packet.
    Supports both sensor node telemetry packets (Pole 1 / Pole 2) and
    gateway health status packets (Pole 3 MESH_STATUS).
    """
    packet_type = data.get("type") or ("status" if "gateway_id" in data and "pole_id" not in data else "telemetry")
    reported = data.get("pole_id")
    mesh_node_id = data.get("mesh_node_id", data.get("node_id"))
    if packet_type == "status" and mesh_node_id is None:
        mesh_node_id = data.get("gateway_id")

    packet: Dict[str, Any] = {
        "packet_type": packet_type,
        "seq": data.get("seq", seq),
        "timestamp": round(float(data.get("timestamp", time.time())), 3),
        "pole_id": None if reported is None else int(reported),
        "mesh_node_id": mesh_node_id,
        "gateway_id": data.get("gateway_id"),
        "node_uid": data.get("node_uid"),
        "network": data.get("network"),
        "water_depth": data.get("water_depth"),
        "distance": data.get("distance"),
        "rise_rate": data.get("rise_rate"),
        "us_quality": data.get("us_quality"),
        "is_upright": data.get("is_upright"),
        "voltage": _number(data, "voltage"),
        "temperature": _number(data, "temperature", "temp"),
        "humidity": _number(data, "humidity", "relative_humidity"),
        "current_a": _number(data, "current_a", "current", "current_ma"),
        "power": _number(data, "power"),
        "energy": _number(data, "energy"),
        "frequency": _number(data, "frequency"),
        "pf": _number(data, "pf"),
        "mq2": _number(data, "mq2"),
        "mq7": _number(data, "mq7"),
        "mq135": _number(data, "mq135"),
        "mq136": _number(data, "mq136"),
        "accel_x": _number(data, "accel_x"),
        "accel_y": _number(data, "accel_y"),
        "accel_z": _number(data, "accel_z"),
        "gyro_x": _number(data, "gyro_x"),
        "gyro_y": _number(data, "gyro_y"),
        "gyro_z": _number(data, "gyro_z"),
        "mpu_temperature": _number(data, "mpu_temperature"),
        "pitch": _number(data, "pitch"),
        "roll": _number(data, "roll"),
        "tilt_angle": _number(data, "tilt_angle"),
        "spikes_rejected": data.get("spikes_rejected"),
        "battery_v": data.get("battery_v"),
        "battery_pct": data.get("battery_pct"),
        "uptime_s": data.get("uptime_s"),
        "mesh_nodes": data.get("mesh_nodes"),
        "all_online": data.get("all_online"),
        "poles_summary": data.get("poles"),
        "sensor_ok": data.get("sensor_ok"),
        "alert": data.get("alert"),
        "alert_code": data.get("alert_code"),
        "alert_text": data.get("alert_text"),
        "muted": data.get("muted"),
        "source": source,
    }
    angles = compute_tilt_angles(packet["accel_x"], packet["accel_y"], packet["accel_z"])
    for key in ("pitch", "roll", "tilt_angle"):
        if packet[key] is None:
            packet[key] = angles[key]
    return packet


def apply_capabilities(packet: Dict[str, Any], sensors) -> Dict[str, Any]:
    """
    Marks readings for unchecked sensors as None internally so missing hardware
    never raises false alarms, while preserving non-zero safety readings.
    """
    if sensors is None:
        return packet
    if "water_depth" not in sensors:
        if packet.get("water_depth") in (0, 0.0, None):
            packet["water_depth"] = None
            packet["distance"] = None
            packet["rise_rate"] = None
            packet["us_quality"] = None
    if "voltage" not in sensors and "pzem" not in sensors:
        if packet.get("voltage") in (0, 0.0, None):
            packet["voltage"] = None
    if "tilt_switch" not in sensors and packet.get("is_upright") is True:
        packet["is_upright"] = None
    if "dht11" not in sensors:
        for key in ("temperature", "humidity"):
            if packet.get(key) in (0, 0.0, None):
                packet[key] = None
    for capability, fields in {
        "mq2": ("mq2",),
        "mq7": ("mq7",),
        "mq135": ("mq135",),
        "mq136": ("mq136",),
        "pzem": ("current_a", "power", "energy", "frequency", "pf"),
    }.items():
        if capability not in sensors:
            for key in fields:
                if packet.get(key) in (0, 0.0, None):
                    packet[key] = None
    if "imu" not in sensors:
        for key in (
            "accel_x", "accel_y", "accel_z", "gyro_x", "gyro_y", "gyro_z",
            "pitch", "roll", "tilt_angle", "mpu_temperature",
        ):
            if packet.get(key) in (0, 0.0, None):
                packet[key] = None
    if "battery" not in sensors:
        if packet.get("battery_v") in (0, 0.0, None):
            packet["battery_v"] = None
        if packet.get("battery_pct") in (0, None):
            packet["battery_pct"] = None
    return packet
