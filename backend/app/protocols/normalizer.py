import time
from typing import Any, Dict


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
        "voltage": data.get("voltage"),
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
    if "voltage" not in sensors:
        if packet.get("voltage") in (0, 0.0, None):
            packet["voltage"] = None
    if "tilt_switch" not in sensors and packet.get("is_upright") is True:
        packet["is_upright"] = None
    if "battery" not in sensors:
        if packet.get("battery_v") in (0, 0.0, None):
            packet["battery_v"] = None
        if packet.get("battery_pct") in (0, None):
            packet["battery_pct"] = None
    return packet
