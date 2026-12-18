"""
The site layout: which devices exist, where they stand and which mesh network
each belongs to.

A node has two identities. `number` is what people see and may edit. `uid` is
permanent and is what telemetry, alerts and forecasts are stored under, so
renumbering a node never detaches its history.
"""
import logging
from dataclasses import asdict, dataclass, field, replace
from typing import Any, Dict, List, Optional

logger = logging.getLogger("nodes.registry")

GATEWAY = "gateway"
RELAY = "relay"
ROLES = (GATEWAY, RELAY)

SENSORS = (
    "water_depth", "voltage", "tilt_switch", "battery", "dht11",
    "mq2", "mq7", "mq135", "mq136", "pzem", "imu",
)
GATEWAY_SENSORS: List[str] = []
RELAY_SENSORS = ["water_depth", "voltage", "tilt_switch", "battery"]

MAX_NODES = 500
# How far one node's radio reaches
MAX_RADIUS_M = 170.0


class LayoutError(ValueError):
    """A change that would leave the site layout inconsistent."""


@dataclass
class Network:
    number: int
    name: str
    serial_port: Optional[str] = None


@dataclass
class Node:
    uid: int
    number: int
    name: str
    network: int = 1
    role: str = RELAY
    lat: Optional[float] = None
    lng: Optional[float] = None
    radius: float = MAX_RADIUS_M
    sensors: List[str] = field(default_factory=list)
    hardware_id: Optional[str] = None
    # pole_id compiled into the original three sketches, used until the board is bound
    legacy_pole_id: Optional[int] = None
    deleted: bool = False

    def public(self) -> Dict[str, Any]:
        data = asdict(self)
        data.pop("deleted")
        data.pop("legacy_pole_id")
        data["placed"] = self.lat is not None and self.lng is not None
        return data


def legacy_layout() -> List[Node]:
    """
    The boards whose readings were stored before sites were configurable. They
    are recreated, without a map position, only for a database holding that history.
    """
    return [
        Node(uid=3, number=1, name="Gateway 1", role=GATEWAY, sensors=list(GATEWAY_SENSORS), legacy_pole_id=3),
        Node(uid=1, number=2, name="Node 2", sensors=list(RELAY_SENSORS), legacy_pole_id=1),
        Node(uid=2, number=3, name="Node 3", sensors=list(RELAY_SENSORS), legacy_pole_id=2),
    ]


class NodeRegistry:
    def __init__(self):
        self._nodes: Dict[int, Node] = {}
        self._networks: Dict[int, Network] = {}
        self.dirty = False

    # ---- loading -------------------------------------------------------

    def load(self, nodes: List[Node], networks: List[Network]):
        # Layouts saved before the range limit may hold a larger radius
        self._nodes = {n.uid: replace(n, radius=min(n.radius, MAX_RADIUS_M)) for n in nodes}
        self._networks = {n.number: n for n in networks}
        self._normalise()

    def snapshot(self):
        return list(self._nodes.values()), self.networks()

    # ---- queries -------------------------------------------------------

    def nodes(self) -> List[Node]:
        return sorted((n for n in self._nodes.values() if not n.deleted), key=lambda n: n.number)

    def networks(self) -> List[Network]:
        return [self._networks[k] for k in sorted(self._networks)]

    def get(self, uid: int) -> Optional[Node]:
        return self._nodes.get(uid)

    def by_number(self, number: int) -> Optional[Node]:
        return next((n for n in self.nodes() if n.number == number), None)

    def number_of(self, uid: int) -> int:
        node = self._nodes.get(uid)
        return node.number if node else uid

    def as_dict(self) -> Dict[str, Any]:
        return {
            "networks": [asdict(n) for n in self.networks()],
            "nodes": [n.public() for n in self.nodes()],
        }

    # ---- matching telemetry to a node ----------------------------------

    def resolve(self, packet: Dict[str, Any]) -> Optional[Node]:
        """
        Finds the node a packet came from. A board nobody has described yet is
        registered without a map position instead of being dropped, so its
        hazards are still analysed and raised.
        """
        uid = packet.get("node_uid")
        if uid is not None:
            node = self._nodes.get(int(uid))
            return node if node and not node.deleted else None

        hardware_id = packet.get("mesh_node_id")
        reported = packet.get("pole_id")
        if hardware_id is not None:
            key = str(hardware_id)
        elif reported is not None:
            key = f"pole:{int(reported)}"
        else:
            return None

        live = self.nodes()
        for node in live:
            if node.hardware_id == key:
                return node

        if reported is not None:
            reported = int(reported)
            for node in live:
                if node.legacy_pole_id == reported and node.hardware_id is None:
                    if hardware_id is not None:
                        node.hardware_id = key
                        self.dirty = True
                    return node
            if hardware_id is None:
                by_number = self.by_number(reported)
                if by_number:
                    return by_number

        return self._register_unplaced(key, packet.get("network"), reported)

    def resolve_gateway(self, packet: Dict[str, Any]) -> Optional[Node]:
        """Resolves a MESH_STATUS heartbeat to the network's gateway node."""
        gateway_id = packet.get("gateway_id")
        key = str(gateway_id) if gateway_id is not None else None
        network = packet.get("network")
        live = self.nodes()
        if key is not None:
            for node in live:
                if node.hardware_id == key:
                    return node
        gw = self._gateway_of(network) if network is not None else next((n for n in live if n.role == GATEWAY), None)
        if gw is not None:
            if key is not None and gw.hardware_id is None:
                gw.hardware_id = key
                self.dirty = True
            return gw
        return None

    def _register_unplaced(self, hardware_id: str, network: Optional[int], reported: Optional[int]) -> Optional[Node]:
        if len(self.nodes()) >= MAX_NODES:
            logger.warning(f"Node limit reached; ignoring unknown device {hardware_id}.")
            return None
        number = self._next_number()
        node = Node(uid=self._next_uid(), number=number, name=f"Unplaced device {number}",
                    network=network or self._default_network(), hardware_id=hardware_id)
        self._nodes[node.uid] = node
        self._normalise()
        self.dirty = True
        logger.info(f"New device {hardware_id} registered as node {number}.")
        return node

    # ---- editing -------------------------------------------------------

    def create(self, **fields) -> Node:
        if len(self.nodes()) >= MAX_NODES:
            raise LayoutError(f"A site can hold at most {MAX_NODES} nodes.")
        number = fields.pop("number", None) or self._next_number()
        network = fields.pop("network", None) or self._default_network()
        role = fields.pop("role", None) or (GATEWAY if not self._gateway_of(network) else RELAY)
        sensors = fields.pop("sensors", None)
        node = Node(uid=self._next_uid(), number=number, network=network, role=role,
                    name=fields.pop("name", None) or f"Node {number}",
                    sensors=sensors if sensors is not None else list(GATEWAY_SENSORS if role == GATEWAY else RELAY_SENSORS),
                    **fields)
        self._validate(node)
        self._nodes[node.uid] = node
        if node.role == GATEWAY:
            self._make_gateway(node)
        self._normalise()
        self.dirty = True
        return node

    def update(self, uid: int, **fields) -> Node:
        current = self._nodes.get(uid)
        if not current or current.deleted:
            raise LayoutError("That node does not exist.")
        changed = replace(current, **fields)
        self._validate(changed)
        if current.role == GATEWAY and changed.role != GATEWAY and changed.network == current.network:
            raise LayoutError("Make another node the gateway first. Every network needs one.")
        self._nodes[uid] = changed
        if changed.role == GATEWAY:
            self._make_gateway(changed)
        self._normalise()
        self.dirty = True
        return self._nodes[uid]

    def delete(self, uid: int):
        node = self._nodes.get(uid)
        if not node or node.deleted:
            raise LayoutError("That node does not exist.")
        # Kept as a tombstone so its uid is never handed to another device
        node.deleted = True
        node.hardware_id = None
        node.legacy_pole_id = None
        node.role = RELAY
        self._normalise()
        self.dirty = True

    def assign_device(self, detected_uid: int, uid: int) -> Node:
        """
        Gives a detected board to a node the operator already placed, and drops the
        stand-in entry. One step, so a packet arriving meanwhile cannot register
        the board a second time.
        """
        detected, target = self._nodes.get(detected_uid), self._nodes.get(uid)
        if not detected or detected.deleted or not target or target.deleted:
            raise LayoutError("That node does not exist.")
        if detected_uid == uid or not detected.hardware_id:
            raise LayoutError("Choose a detected board and a different node to receive it.")
        board = detected.hardware_id
        self.delete(detected_uid)
        target.hardware_id = board
        return target

    def update_network(self, number: int, name: Optional[str] = None, serial_port: Optional[str] = None) -> Network:
        network = self._networks.get(number)
        if not network:
            raise LayoutError("That network does not exist.")
        if name is not None:
            network.name = name.strip() or network.name
        if serial_port is not None:
            port = serial_port.strip() or None
            if port and any(n.serial_port == port and n.number != number for n in self.networks()):
                raise LayoutError(f"{port} is already used by another network.")
            network.serial_port = port
        self.dirty = True
        return network

    def add_devices(self, count: int, network: Optional[int] = None) -> List[Node]:
        """
        Appends `count` devices to a network, or to a new one when none is named.
        Nodes already on the site are left as they are.
        """
        room = MAX_NODES - len(self.nodes())
        if not 1 <= count <= room:
            raise LayoutError(f"A site can hold at most {MAX_NODES} nodes; {room} more will fit.")
        if network is None:
            network = max(self._networks, default=0) + 1
        elif network < 1:
            raise LayoutError("Network numbers start at 1.")
        return [self.create(network=network) for _ in range(count)]

    def import_layout(self, payload: Dict[str, Any]):
        """Replaces the layout with an exported one, keeping history for matching numbers."""
        entries = payload.get("nodes") or []
        if not entries:
            raise LayoutError("The file contains no nodes.")
        if len(entries) > MAX_NODES:
            raise LayoutError(f"A site can hold at most {MAX_NODES} nodes.")
        numbers = [e.get("number") for e in entries]
        if len(set(numbers)) != len(numbers):
            raise LayoutError("Node numbers in the file are not unique.")

        previous = {n.number: n for n in self.nodes()}
        next_uid = self._next_uid()
        imported: Dict[int, Node] = {}
        for entry in entries:
            old = previous.get(entry["number"])
            uid = old.uid if old else next_uid
            if not old:
                next_uid += 1
            node = Node(
                uid=uid, number=int(entry["number"]), name=entry.get("name") or f"Node {entry['number']}",
                network=int(entry.get("network") or 1), role=entry.get("role") or RELAY,
                lat=entry.get("lat"), lng=entry.get("lng"), radius=min(float(entry.get("radius") or MAX_RADIUS_M), MAX_RADIUS_M),
                sensors=list(entry.get("sensors") or []), hardware_id=entry.get("hardware_id") or None,
                legacy_pole_id=old.legacy_pole_id if old else None)
            self._validate(node, peers=imported.values())
            imported[uid] = node
        for uid, node in self._nodes.items():
            if uid not in imported:
                imported[uid] = replace(node, deleted=True, hardware_id=None, legacy_pole_id=None)
        self._nodes = imported
        for meta in payload.get("networks") or []:
            number = int(meta["number"])
            self._networks[number] = Network(number, meta.get("name") or f"Network {number}", meta.get("serial_port"))
        self._normalise()
        self.dirty = True

    # ---- invariants ----------------------------------------------------

    def _validate(self, node: Node, peers=None):
        peers = list(peers) if peers is not None else self.nodes()
        if node.number < 1:
            raise LayoutError("Node numbers start at 1.")
        if node.network < 1:
            raise LayoutError("Network numbers start at 1.")
        if node.role not in ROLES:
            raise LayoutError("Role must be gateway or relay.")
        unknown = set(node.sensors) - set(SENSORS)
        if unknown:
            raise LayoutError(f"Unknown sensor: {', '.join(sorted(unknown))}.")
        if not 0 < node.radius <= MAX_RADIUS_M:
            raise LayoutError(f"Coverage radius must be above 0 and at most {MAX_RADIUS_M:g} m.")
        if (node.lat is None) != (node.lng is None):
            raise LayoutError("A position needs both latitude and longitude.")
        if node.lat is not None and not (-90 <= node.lat <= 90 and -180 <= node.lng <= 180):
            raise LayoutError("That position is not on the map.")
        for other in peers:
            if other.uid == node.uid:
                continue
            if other.number == node.number:
                raise LayoutError(f"Node number {node.number} is already in use.")
            if node.hardware_id and other.hardware_id == node.hardware_id:
                raise LayoutError(f"That board is already assigned to node {other.number}.")

    def _make_gateway(self, gateway: Node):
        for node in self.nodes():
            if node.uid != gateway.uid and node.network == gateway.network and node.role == GATEWAY:
                node.role = RELAY

    def _gateway_of(self, network: int) -> Optional[Node]:
        return next((n for n in self.nodes() if n.network == network and n.role == GATEWAY), None)

    def _normalise(self):
        """Every network in use has exactly one gateway and an entry of its own."""
        members: Dict[int, List[Node]] = {}
        for node in self.nodes():
            members.setdefault(node.network, []).append(node)
        for group in members.values():
            gateways = [n for n in group if n.role == GATEWAY]
            if not gateways:
                group[0].role = GATEWAY
            for extra in gateways[1:]:
                extra.role = RELAY
        self._networks = {
            number: self._networks.get(number) or Network(number, f"Network {number}") for number in members
        }

    def _next_uid(self) -> int:
        return max(self._nodes, default=0) + 1

    def _next_number(self) -> int:
        used = {n.number for n in self.nodes()}
        number = 1
        while number in used:
            number += 1
        return number

    def _default_network(self) -> int:
        return min(self._networks, default=1)


node_registry = NodeRegistry()
