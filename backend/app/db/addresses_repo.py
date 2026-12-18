"""Cache of reverse-geocoded addresses, keyed by position."""
from typing import Dict, Tuple

from .connection import get_pool


async def load_addresses(source: str) -> Dict[Tuple[float, float], str]:
    async with get_pool().acquire() as conn:
        rows = await conn.fetch("SELECT lat, lng, address FROM node_addresses WHERE source = $1", source)
    return {(r["lat"], r["lng"]): r["address"] for r in rows}


async def save_address(position: Tuple[float, float], address: str, source: str):
    async with get_pool().acquire() as conn:
        await conn.execute(
            """INSERT INTO node_addresses (lat, lng, address, source) VALUES ($1, $2, $3, $4)
               ON CONFLICT (lat, lng) DO UPDATE SET address = EXCLUDED.address, source = EXCLUDED.source""",
            position[0], position[1], address, source)
