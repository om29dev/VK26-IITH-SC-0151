import json
import logging
from dataclasses import asdict

from app.db.connection import get_pool
from app.nodes import Network, Node, NodeRegistry
from app.nodes.registry import legacy_layout

logger = logging.getLogger("db.nodes_repo")

_NODE_COLUMNS = (
    "uid", "number", "name", "network", "role", "lat", "lng", "radius",
    "sensors", "hardware_id", "legacy_pole_id", "deleted",
)


async def load_layout(registry: NodeRegistry) -> bool:
    """Reads the stored layout into the registry. A new database starts with no nodes."""
    pool = get_pool()
    if not pool:
        return False
    try:
        async with pool.acquire() as conn:
            node_rows = await conn.fetch(f"SELECT {', '.join(_NODE_COLUMNS)} FROM nodes")
            network_rows = await conn.fetch("SELECT number, name, serial_port FROM networks")
        if not node_rows:
            async with pool.acquire() as conn:
                has_history = await conn.fetchval(
                    "SELECT EXISTS (SELECT 1 FROM telemetry WHERE pole_id IN (1, 2, 3))"
                    " OR EXISTS (SELECT 1 FROM alerts WHERE pole_id IN (1, 2, 3))"
                )
            registry.load(legacy_layout() if has_history else [], [])
            registry.dirty = True
            return await save_layout(registry)
        nodes = []
        for row in node_rows:
            data = dict(row)
            data["sensors"] = json.loads(data["sensors"] or "[]")
            nodes.append(Node(**data))
        registry.load(nodes, [Network(**dict(r)) for r in network_rows])
        registry.dirty = False
        return True
    except Exception as e:
        logger.error(f"Could not load the site layout: {e}")
        return False


async def save_layout(registry: NodeRegistry) -> bool:
    """Writes the whole layout in one transaction. A site is at most a few hundred rows."""
    pool = get_pool()
    if not pool:
        return False
    nodes, networks = registry.snapshot()
    records = []
    for node in nodes:
        data = asdict(node)
        data["sensors"] = json.dumps(data["sensors"])
        records.append(tuple(data[c] for c in _NODE_COLUMNS))
    placeholders = ", ".join(f"${i + 1}" for i in range(len(_NODE_COLUMNS)))
    try:
        async with pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("DELETE FROM nodes")
                await conn.execute("DELETE FROM networks")
                await conn.executemany(
                    f"INSERT INTO nodes ({', '.join(_NODE_COLUMNS)}) VALUES ({placeholders})", records
                )
                await conn.executemany(
                    "INSERT INTO networks (number, name, serial_port) VALUES ($1, $2, $3)",
                    [(n.number, n.name, n.serial_port) for n in networks],
                )
        registry.dirty = False
        return True
    except Exception as e:
        logger.error(f"Could not save the site layout: {e}")
        return False
