"""
Placeholder vault for the Bedrock assistant: the model sees NODE_3, PERSON_1,
NETWORK_2 and never a node name, address, coordinate, person, phone number,
device id or network name.

One vault per request, in memory only. Text and tool results are redacted on the
way to the model; tool arguments are restored before a tool runs; the answer is
restored before it reaches the browser.
"""
import datetime
import re
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from app.nodes import NodeRegistry

PLACEHOLDER = re.compile(r"\b(NODE|NETWORK|PERSON|ADDRESS|PHONE|DEVICE|EMAIL)_(\d+)\b")
_PHONE = re.compile(r"(?<![\w.])\+?\d[\d\s().-]{7,}\d(?!\w)(?!\.\d)")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
_COORDINATE = re.compile(r"-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}|-?\d{1,3}\.\d{5,}")
_NODE_REF = re.compile(r"\b(node|pole|gateway|relay)(?:\s+(?:no\.?|number)?\s*#?\s*|\s*#\s*)(\d+)\b", re.IGNORECASE)
_NETWORK_REF = re.compile(r"\b(network|mesh)(?:\s+#?\s*|\s*#\s*)(\d+)\b", re.IGNORECASE)
_ISO_TIME = re.compile(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}")

# Never sent, in any form
DROP_KEYS = {"lat", "lng", "latitude", "longitude", "radius", "position", "serial_port", "port", "broker", "host",
             "topic", "mqtt_host", "mqtt_topic", "raw_payload", "source", "notes", "last_error"}
NODE_UID_KEYS = {"pole_id", "uid", "node_uid", "active_pole"}
NODE_NUMBER_KEYS = {"node"}
PERSON_KEYS = {"assigned_to", "resolved_by", "operator", "acknowledged_by", "display_name", "added_by", "actor", "actor_label"}
TIME_KEYS = {"timestamp", "time", "recorded_at", "triggered_at", "assigned_at", "updated_at", "resolved_at", "created_at", "at"}
NODE_KEYED_TOOLS = {"get_water_limits"}


@dataclass
class _Entry:
    placeholder: str
    raw: Any          # what a tool needs (node number, a name)
    display: str      # what the operator reads in the answer


class PlaceholderVault:
    def __init__(self, registry: NodeRegistry, people: Iterable[str] = (), addresses: Iterable[str] = (),
                 clock: Callable[[], float] = time.time):
        self.registry = registry
        self._clock = clock
        self._entries: Dict[str, _Entry] = {}
        self._by_key: Dict[Tuple[str, Any], str] = {}
        self._literals: List[Tuple[str, str]] = []
        self._counters: Dict[str, int] = {}

        for node in sorted(registry.nodes(), key=lambda n: n.number):
            placeholder = self._add("NODE", ("uid", node.uid), node.number, f"node {node.number} ({node.name})")
            self._by_key[("number", node.number)] = placeholder
            self._literal(node.name, placeholder)
            if node.hardware_id:
                self._add("DEVICE", ("device", node.hardware_id), node.hardware_id, node.hardware_id)
                self._literal(node.hardware_id, self._by_key[("device", node.hardware_id)])
        for network in registry.networks():
            placeholder = self._add("NETWORK", ("network", network.number), network.number, network.name)
            self._literal(network.name, placeholder)
        for person in people:
            self.person(person)
        for address in addresses:
            if address and address.strip():
                placeholder = self._add("ADDRESS", ("address", address.strip().lower()), address, address)
                self._literal(address.strip(), placeholder)
                # Operators name a place by part of its address ("Shivaji Nagar"), so each part is hidden too
                for part in address.split(","):
                    if len(part.strip()) >= 4 and not part.strip().isdigit():
                        self._literal(part.strip(), placeholder)

    # ---- bookkeeping -------------------------------------------------

    def _add(self, kind: str, key: Tuple[str, Any], raw: Any, display: str) -> str:
        if key in self._by_key:
            return self._by_key[key]
        self._counters[kind] = self._counters.get(kind, 0) + 1
        placeholder = f"{kind}_{self._counters[kind]}"
        self._entries[placeholder] = _Entry(placeholder, raw, display)
        self._by_key[key] = placeholder
        return placeholder

    def _literal(self, text: Optional[str], placeholder: str):
        text = (text or "").strip()
        if len(text) >= 2 and not PLACEHOLDER.fullmatch(text):
            self._literals.append((text, placeholder))
            self._literals.sort(key=lambda item: len(item[0]), reverse=True)

    def person(self, name: Any) -> str:
        text = str(name).strip()
        if not text:
            return text
        if PLACEHOLDER.fullmatch(text):
            return text
        placeholder = self._add("PERSON", ("person", text.lower()), text, text)
        self._literal(text, placeholder)
        return placeholder

    def node_by_uid(self, uid: Any) -> Any:
        try:
            return self._by_key.get(("uid", int(uid)), "NODE_UNKNOWN")
        except (TypeError, ValueError):
            return self.redact_text(str(uid))

    def node_by_number(self, number: Any) -> Any:
        try:
            return self._by_key.get(("number", int(number)), "NODE_UNKNOWN")
        except (TypeError, ValueError):
            return self.redact_text(str(number))

    def network(self, number: Any) -> Any:
        try:
            return self._add("NETWORK", ("network", int(number)), int(number), f"network {int(number)}")
        except (TypeError, ValueError):
            return self.redact_text(str(number))

    # ---- towards the model -------------------------------------------

    def redact_text(self, text: str) -> str:
        if not text:
            return text
        text = _EMAIL.sub(lambda m: self._add("EMAIL", ("email", m.group(0).lower()), m.group(0), m.group(0)), text)
        text = _COORDINATE.sub("[location removed]", text)
        text = _PHONE.sub(lambda m: self._add("PHONE", ("phone", re.sub(r"\D", "", m.group(0))), m.group(0), m.group(0)), text)
        for literal, placeholder in self._literals:
            text = re.sub(rf"(?<!\w){re.escape(literal)}(?!\w)", placeholder, text, flags=re.IGNORECASE)
        text = _NODE_REF.sub(lambda m: self.node_by_number(m.group(2)), text)
        text = _NETWORK_REF.sub(lambda m: self.network(m.group(2)), text)
        return text

    def _relative(self, value: Any) -> Any:
        try:
            if isinstance(value, (int, float)) and value > 1e9:
                moment = float(value)
            elif isinstance(value, str) and _ISO_TIME.match(value):
                moment = datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
            elif isinstance(value, datetime.datetime):
                moment = value.timestamp()
            else:
                return value
        except ValueError:
            return value
        minutes = round((moment - self._clock()) / 60)
        return "now" if minutes == 0 else f"{minutes:+d} min"

    def redact_value(self, value: Any, key: Optional[str] = None, tool: Optional[str] = None) -> Any:
        if isinstance(value, dict):
            return self._redact_dict(value, node_keyed=tool in NODE_KEYED_TOOLS or key == "nodes")
        if isinstance(value, (list, tuple)):
            return [self.redact_value(item, key) for item in value]
        if key in TIME_KEYS or isinstance(value, datetime.datetime):
            return self._relative(value)
        if isinstance(value, str):
            return self.redact_text(value)
        return value

    def _redact_dict(self, data: Dict[str, Any], node_keyed: bool = False) -> Dict[str, Any]:
        is_node = "uid" in data and ("number" in data or "id" in data)
        is_network = not is_node and "number" in data and "name" in data
        out: Dict[str, Any] = {}
        for raw_key, value in data.items():
            key = str(raw_key)
            if key in DROP_KEYS or key in ("hardware_id", "mesh_node_id"):
                continue
            if node_keyed and key.lstrip("-").isdigit():
                out[self.node_by_number(key)] = self.redact_value(value)
            elif is_node and key in ("name",):
                continue
            elif is_node and key in ("id", "number"):
                out["node"] = self.node_by_number(value)
            elif is_network and key == "number":
                out["network"] = self.network(value)
            elif is_network and key == "name":
                continue
            elif key in NODE_UID_KEYS:
                out["node" if key != "uid" else key] = self.node_by_uid(value) if value is not None else None
            elif key in NODE_NUMBER_KEYS and isinstance(value, (int, str)) and not isinstance(value, bool):
                out[key] = self.node_by_number(value)
            elif key == "network" and isinstance(value, int):
                out[key] = self.network(value)
            elif key in PERSON_KEYS and isinstance(value, str):
                out[key] = self.person(value)
            elif key == "email" and isinstance(value, str):
                out[key] = self.redact_text(value)
            else:
                out[key] = self.redact_value(value, key)
        return out

    # ---- back from the model -----------------------------------------

    def restore_text(self, text: str) -> str:
        return PLACEHOLDER.sub(lambda m: self._entries[m.group(0)].display if m.group(0) in self._entries else m.group(0), text or "")

    def _restore_raw(self, text: str) -> Any:
        if text in self._entries:
            return self._entries[text].raw
        return PLACEHOLDER.sub(lambda m: str(self._entries[m.group(0)].raw) if m.group(0) in self._entries else m.group(0), text)

    def restore_args(self, args: Any) -> Any:
        """Tool arguments with real values, so the tool runs against the real site."""
        if isinstance(args, dict):
            return {k: self.restore_args(v) for k, v in args.items()}
        if isinstance(args, list):
            return [self.restore_args(v) for v in args]
        if isinstance(args, str):
            return self._restore_raw(args.strip())
        return args

    @property
    def known_values(self) -> List[str]:
        """Every real value this vault hides; tests assert none of them reach the model."""
        return [str(e.raw) for e in self._entries.values() if not e.placeholder.startswith(("NODE_", "NETWORK_"))] + \
            [literal for literal, _ in self._literals]
