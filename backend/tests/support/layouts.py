"""A small placed site for tests to work against."""
from app.nodes import NodeRegistry
from app.nodes.registry import legacy_layout

POSITIONS = {1: (18.5204, 73.8567, 170.0), 2: (18.5221, 73.8592, 150.0), 3: (18.5235, 73.8580, 120.0)}


def three_boards():
    nodes = legacy_layout()
    for node in nodes:
        node.lat, node.lng, node.radius = POSITIONS[node.uid]
    return nodes


def site() -> NodeRegistry:
    registry = NodeRegistry()
    registry.load(three_boards(), [])
    registry.dirty = False
    return registry
