"""
What the assistant can read, and what it can propose.

Reads are answered from the active telemetry stream only. Nothing here changes
data: a `propose_*` tool returns the exact request the operator would be
confirming, and the dashboard sends it only when they press Confirm.
"""
import time
from typing import Any, Callable, Dict, List, Optional

from app.core.wire import iso_utc, to_wire
from app.db import get_alerts, get_recent_telemetry, get_telemetry_series, get_telemetry_stats
from app.forecasting.warning_skill import DEFINITIONS, warning_skill_summary
from app.nodes import NodeRegistry
from app.protocols.stream_source import stream_selector

MAX_HISTORY_MINUTES = 7 * 24 * 60


def _tool(name: str, description: str, properties: Optional[Dict[str, Any]] = None, required=()) -> Dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {"type": "object", "properties": properties or {}, "required": list(required)},
        },
    }


_NODE = {"node": {"type": "integer", "description": "Node number as shown on the map"}}
_MINUTES = {"minutes": {"type": "integer", "description": "How far back to look, in minutes"}}

TOOL_DEFINITIONS = [
    _tool("get_site_layout", "Every node and network: role, position, fitted sensors, assigned board."),
    _tool("get_live_readings", "Latest sensor readings. Omit node for all nodes.", _NODE),
    _tool("get_history", "Averaged readings of one node over time.", {**_NODE, **_MINUTES}, ["node"]),
    _tool("get_statistics", "Minimum, maximum and average per node.", {**_NODE, **_MINUTES}),
    _tool("get_alerts", "Alerts with their status and assignee.",
          {**_NODE, "status": {"type": "string", "enum": ["OPEN", "RESOLVED", "ALL"]}}),
    _tool("get_forecast", "Water level forecast for one node.", _NODE, ["node"]),
    _tool("get_forecast_evaluation",
          "How well the water forecast warns before floods, as on the Analytics Overview card: crossings warned, "
          "false warnings, median lead time and change from the previous model. Includes what each number means.",
          {"threshold_cm": {"type": "integer", "description": "Water depth threshold in cm, default 10"}}),
    _tool("get_water_limits", "Water depth warning limit set for each node, in cm."),
    _tool("get_system_health", "Backend, database, serial, MQTT and data stream status."),
    _tool("propose_assign_alert", "Ask the operator to confirm assigning an alert to a person or team.",
          {"alert_id": {"type": "integer"}, "assigned_to": {"type": "string"}, "notes": {"type": "string"}},
          ["alert_id", "assigned_to"]),
    _tool("propose_resolve_alert", "Ask the operator to confirm resolving an alert.",
          {"alert_id": {"type": "integer"}}, ["alert_id"]),
    _tool("propose_water_limit", "Ask the operator to confirm a new water warning limit for a node.",
          {**_NODE, "limit_cm": {"type": "number"}}, ["node", "limit_cm"]),
]


class AssistantToolbox:
    def __init__(self, registry: NodeRegistry, forecaster: Any, health: Callable[[], Dict[str, Any]]):
        self.registry = registry
        self.forecaster = forecaster
        self.health = health

    def _uid(self, node_number: Any) -> int:
        node = self.registry.by_number(int(node_number))
        if not node:
            raise ValueError(f"There is no node {node_number}.")
        return node.uid

    async def latest_by_uid(self) -> Dict[int, Dict[str, Any]]:
        limit = max(120, len(self.registry.nodes()) * 6)
        rows = await get_recent_telemetry(limit=limit, stream=stream_selector.active)
        return {row["pole_id"]: row for row in rows if row.get("pole_id")}

    async def open_alerts(self, uid: Optional[int] = None, status: str = "OPEN") -> List[Dict[str, Any]]:
        rows = await get_alerts(status=status, pole_id=uid, limit=40, stream=stream_selector.active)
        return [self._describe_alert(row) for row in rows]

    def _describe_alert(self, alert: Dict[str, Any]) -> Dict[str, Any]:
        keys = ("id", "severity", "title", "status", "assigned_to", "triggered_at", "resolved_at", "notes")
        return {"node": self.registry.number_of(alert.get("pole_id")), **{k: alert.get(k) for k in keys}}

    @staticmethod
    def _compact(row: Dict[str, Any], registry: NodeRegistry) -> Dict[str, Any]:
        document = to_wire(row, registry)
        return {
            "node": document["node"]["id"],
            "recorded_at": document["recorded_at"],
            "status": document["status"],
            "readings": {
                name: f"{r['value']} {r['unit'] or ''}".strip()
                for name, r in document["sensors"].items() if r["status"] == "CONNECTED"
            },
            "anomaly_score": document["analysis"]["anomaly_score"],
        }

    async def run(self, name: str, args: Dict[str, Any], actions: List[Dict[str, Any]]) -> Any:
        """Executes one tool call. Mistakes by the model come back as readable errors."""
        handler = getattr(self, f"_tool_{name}", None)
        if not handler:
            return {"error": f"Unknown tool {name}."}
        try:
            return await handler(args or {}, actions)
        except (ValueError, TypeError, KeyError) as exc:
            return {"error": str(exc)}

    async def _tool_get_site_layout(self, args, actions):
        return self.registry.as_dict()

    async def _tool_get_live_readings(self, args, actions):
        latest = await self.latest_by_uid()
        if args.get("node") is not None:
            row = latest.get(self._uid(args["node"]))
            return self._compact(row, self.registry) if row else {"error": "No data from that node."}
        return [self._compact(row, self.registry) for row in latest.values()]

    async def _tool_get_history(self, args, actions):
        uid = self._uid(args["node"])
        minutes = min(max(int(args.get("minutes") or 60), 1), MAX_HISTORY_MINUTES)
        rows = await get_telemetry_series(
            time.time() - minutes * 60, max(1.0, minutes * 60 / 30), pole_id=uid, stream=stream_selector.active
        )
        keys = ("water_depth", "distance", "rise_rate", "us_quality", "voltage", "battery_pct", "battery_v", "spikes_rejected")
        return [
            {"time": iso_utc(row["timestamp"]), **{k: row[k] for k in keys if row.get(k) is not None}}
            for row in rows
        ]

    async def _tool_get_statistics(self, args, actions):
        uid = self._uid(args["node"]) if args.get("node") is not None else None
        since = time.time() - int(args["minutes"]) * 60 if args.get("minutes") else None
        stats = await get_telemetry_stats(since_timestamp=since, pole_id=uid, stream=stream_selector.active)
        return {
            "sample_count": stats.get("sample_count", 0),
            "nodes": {self.registry.number_of(k): v for k, v in stats.get("poles", {}).items()},
        }

    async def _tool_get_alerts(self, args, actions):
        uid = self._uid(args["node"]) if args.get("node") is not None else None
        return await self.open_alerts(uid, str(args.get("status") or "OPEN"))

    async def _tool_get_forecast(self, args, actions):
        return self.forecaster.get_pole_forecast(self._uid(args["node"])).model_dump(by_alias=True)

    async def _tool_get_forecast_evaluation(self, args, actions):
        try:
            summary = warning_skill_summary(int(args.get("threshold_cm") or 10))
        except LookupError as exc:
            return {"error": str(exc), "definitions": DEFINITIONS}
        return {**summary, "definitions": DEFINITIONS}

    async def _tool_get_water_limits(self, args, actions):
        return {node.number: self.forecaster.limit_for(node.uid) for node in self.registry.nodes()}

    async def _tool_get_system_health(self, args, actions):
        return self.health()

    # ---- proposals -----------------------------------------------------

    async def _find_alert(self, alert_id: Any) -> Dict[str, Any]:
        for alert in await self.open_alerts():
            if alert["id"] == int(alert_id):
                return alert
        raise ValueError(f"There is no open alert {alert_id}.")

    @staticmethod
    def _propose(actions, label: str, path: str, body: Dict[str, Any]):
        action = {"id": f"action-{len(actions) + 1}", "label": label, "method": "POST", "path": path, "body": body}
        actions.append(action)
        return {"proposed": label, "note": "Waiting for the operator to press Confirm. Nothing has changed yet."}

    async def _tool_propose_assign_alert(self, args, actions):
        alert = await self._find_alert(args["alert_id"])
        assignee = str(args["assigned_to"]).strip()
        if not assignee:
            raise ValueError("Who should the alert be assigned to?")
        return self._propose(
            actions, f"Assign alert {alert['id']} (node {alert['node']}: {alert['title']}) to {assignee}",
            f"/api/alerts/{alert['id']}/assign", {"assigned_to": assignee, "notes": args.get("notes")})

    async def _tool_propose_resolve_alert(self, args, actions):
        alert = await self._find_alert(args["alert_id"])
        return self._propose(
            actions, f"Resolve alert {alert['id']} (node {alert['node']}: {alert['title']})",
            f"/api/alerts/{alert['id']}/resolve", {"resolved_by": "Operator"})

    async def _tool_propose_water_limit(self, args, actions):
        uid = self._uid(args["node"])
        limit = float(args["limit_cm"])
        if not 0 < limit <= 500:
            raise ValueError("The water limit must be between 0 and 500 cm.")
        return self._propose(
            actions, f"Set the water warning limit of node {args['node']} to {limit:g} cm",
            "/api/forecast/thresholds", {"pole_id": uid, "warning_threshold_cm": limit})
