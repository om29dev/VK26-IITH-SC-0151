"""
The one telemetry format leaving the backend: WebSocket, REST and CSV all use it.

Internally a packet is a flat dict that mirrors the database row. `to_wire` turns
it into a versioned document where every sensor states its value, unit and
whether it is connected, so a missing reading is never shown as zero.
"""
import datetime
from typing import Any, Dict, Optional

from app.core.hazards import is_tilted, VOLTAGE_ALARM_V
from app.nodes import NodeRegistry, node_registry

SCHEMA_VERSION = 1

# wire name -> (internal key, unit)
SENSOR_FIELDS = {
    "water_depth": ("water_depth", "cm"),
    "distance": ("distance", "cm"),
    "rise_rate": ("rise_rate", "cm/min"),
    "us_quality": ("us_quality", "%"),
    "voltage": ("voltage", "V"),
    "spikes_rejected": ("spikes_rejected", "count"),
    "battery_pct": ("battery_pct", "%"),
    "battery_v": ("battery_v", "V"),
}


def _reading(value: Any, unit: Optional[str]) -> Dict[str, Any]:
    return {"value": value, "unit": unit, "status": "NOT_CONNECTED" if value is None else "CONNECTED"}


def iso_utc(timestamp: float) -> str:
    moment = datetime.datetime.fromtimestamp(timestamp, datetime.timezone.utc)
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def hazard_status(packet: Dict[str, Any]) -> str:
    voltage = packet.get("voltage")
    if (voltage is not None and voltage > VOLTAGE_ALARM_V) or is_tilted(packet):
        return "CRITICAL"
    return "WARNING" if packet.get("is_ml_anomaly") else "NORMAL"


_STATUS_RANK = {"NORMAL": 0, "WARNING": 1, "CRITICAL": 2}


def _worse(recorded: Optional[str], derived: str) -> str:
    """
    Ingestion records the status judged on raw readings; the stored values are
    smoothed and can sit below the limit. Rows from before that keep "NORMAL".
    """
    if _STATUS_RANK.get(recorded or "", -1) > _STATUS_RANK[derived]:
        return recorded
    return derived


def node_block(uid: int, registry: NodeRegistry = node_registry) -> Dict[str, Any]:
    node = registry.get(uid)
    if not node:
        return {"id": uid, "uid": uid, "name": f"Node {uid}", "network": 1, "role": "relay", "hardware_id": None}
    return {
        "id": node.number,
        "uid": node.uid,
        "name": node.name,
        "network": node.network,
        "role": node.role,
        "hardware_id": node.hardware_id,
    }


def to_wire(packet: Dict[str, Any], registry: NodeRegistry = node_registry) -> Dict[str, Any]:
    upright = packet.get("is_upright")
    sensors = {"tilted": _reading(None if upright is None else not upright, None)}
    for name, (key, unit) in SENSOR_FIELDS.items():
        sensors[name] = _reading(packet.get(key), unit)

    document = {
        "schema_version": SCHEMA_VERSION,
        "type": "telemetry",
        "node": node_block(int(packet.get("pole_id") or 0), registry),
        "sequence": packet.get("seq"),
        "recorded_at": iso_utc(float(packet.get("timestamp") or 0.0)),
        "source": packet.get("source"),
        "status": _worse(packet.get("status"), hazard_status(packet)),
        "sensors": sensors,
        "analysis": {
            "anomaly_score": packet.get("anomaly_score"),
            "is_anomaly": bool(packet.get("is_ml_anomaly")),
            "electrocution_risk_index": packet.get("electrocution_risk_index"),
        },
    }
    if packet.get("flood_forecast"):
        document["forecast"] = packet["flood_forecast"]
    if any(packet.get(k) is not None for k in ("alert", "alert_code", "alert_text", "muted")):
        document["device_alert"] = {
            "active": packet.get("alert"),
            "code": packet.get("alert_code"),
            "text": packet.get("alert_text"),
            "muted": packet.get("muted"),
        }
    if packet.get("packet_type") == "status" or packet.get("uptime_s") is not None or packet.get("mesh_nodes") is not None:
        document["gateway"] = {
            "is_heartbeat": packet.get("packet_type") == "status",
            "uptime_s": packet.get("uptime_s"),
            "mesh_nodes": packet.get("mesh_nodes"),
            "all_online": packet.get("all_online"),
        }
    return document
