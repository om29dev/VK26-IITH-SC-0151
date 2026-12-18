"""Rule based answers used when no language model is running."""
from typing import Any, Dict, List, Optional

from app.core.hazards import VOLTAGE_ALARM_V, is_tilted
from app.nodes import NodeRegistry


def _value(reading: Dict[str, Any], key: str, unit: str, digits: int = 1) -> str:
    value = reading.get(key)
    return "Not Connected" if value is None else f"{value:.{digits}f} {unit}".strip()


def _tilt_text(reading: Dict[str, Any]) -> str:
    switch = reading.get("is_upright")
    switch_text = "Not Connected" if switch is None else ("Upright" if switch else "Tilted")
    return f"tilt switch {switch_text}"


def build_offline_ai_response(
    query: str,
    latest_by_uid: Dict[int, Dict[str, Any]],
    active_alerts: List[Dict[str, Any]],
    registry: NodeRegistry,
    focus_uid: Optional[int] = None,
) -> str:
    q = query.lower()
    nodes = registry.nodes()
    if focus_uid and any(word in q for word in ("this node", "selected", "here")):
        nodes = [n for n in nodes if n.uid == focus_uid]

    readings = [(node, latest_by_uid.get(node.uid)) for node in nodes]
    live = [(node, data) for node, data in readings if data]
    def numbers(found):
        return ", ".join(str(n.number) for n in found)

    voltage = [n for n, d in live if (d.get("voltage") or 0) > VOLTAGE_ALARM_V]
    tilted = [n for n, d in live if is_tilted(d)]
    unusual = [n for n, d in live if d.get("is_ml_anomaly")]
    silent = [n for n, d in readings if not d]

    if any(k in q for k in ("volt", "electric", "shock", "power")):
        lines = ["### Electrical readings"]
        lines += [f"- Node {n.number}: voltage {_value(d, 'voltage', 'V')}"
                  for n, d in live]
        if voltage:
            lines.append(f"\n**Critical:** voltage above {VOLTAGE_ALARM_V:.0f} V on node {numbers(voltage)}. "
                         "Keep clear and isolate power.")
    elif any(k in q for k in ("water", "depth", "flood", "submers")):
        lines = ["### Water depth"]
        lines += [f"- Node {n.number}: {_value(d, 'water_depth', 'cm')}" for n, d in live]
    elif any(k in q for k in ("tilt", "fall", "angle", "upright", "collapse")):
        lines = ["### Tilt"]
        lines += [f"- Node {n.number}: {_tilt_text(d)}" for n, d in live]
    elif any(k in q for k in ("alert", "incident", "assign")):
        lines = [f"### Open alerts: {len(active_alerts)}"]
        lines += [f"- Node {a['node']}: {a['title']} ({a['status']}, {a.get('assigned_to') or 'unassigned'})"
                  for a in active_alerts[:15]]
    else:
        safe = not (voltage or tilted or unusual)
        if not live:
            lines = ["### Fleet Condition: no data", "No node is reporting on the active stream."]
        else:
            lines = [f"### Fleet Condition: {'normal' if safe else 'hazards active'}"]
        if voltage:
            lines.append(f"- **Critical:** voltage hazard on node {numbers(voltage)}.")
        if tilted:
            lines.append(f"- **Critical:** tilt on node {numbers(tilted)}.")
        if unusual:
            lines.append(f"- Unusual readings on node {numbers(unusual)}.")
        lines.append(f"- {len(live)} of {len(nodes)} nodes reporting, {len(active_alerts)} open alerts.")

    if silent and live:
        lines.append(f"\nNo data from node {numbers(silent)}.")
    return "\n".join(lines)
