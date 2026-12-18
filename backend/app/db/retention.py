"""Deletes telemetry and forecasts older than the configured retention."""
import asyncio
import logging
import time
from typing import Dict, Optional

from app.core.config import settings
from app.db.connection import get_pool

logger = logging.getLogger("db.retention")

PRUNE_INTERVAL_SEC = 3600
# Small batches keep each transaction short while ingestion keeps writing
_BATCH_ROWS = 10000


async def _delete_in_batches(conn, sql: str, cutoff) -> int:
    removed = 0
    while True:
        status = await conn.execute(sql, cutoff, _BATCH_ROWS)
        count = int(status.split()[-1]) if status.split()[-1].isdigit() else 0
        removed += count
        if count < _BATCH_ROWS:
            return removed


async def prune_old_rows(now: Optional[float] = None) -> Dict[str, int]:
    """Removes rows past their retention. A retention of 0 days keeps everything."""
    pool = get_pool()
    removed = {"telemetry": 0, "flood_forecasts": 0}
    if not pool:
        return removed
    now = time.time() if now is None else now
    try:
        async with pool.acquire() as conn:
            if settings.TELEMETRY_RETENTION_DAYS > 0:
                removed["telemetry"] = await _delete_in_batches(conn, """
                    DELETE FROM telemetry WHERE id IN (
                        SELECT id FROM telemetry WHERE timestamp < $1 LIMIT $2)
                """, now - settings.TELEMETRY_RETENTION_DAYS * 86400)
            if settings.FORECAST_RETENTION_DAYS > 0:
                removed["flood_forecasts"] = await _delete_in_batches(conn, """
                    DELETE FROM flood_forecasts WHERE id IN (
                        SELECT id FROM flood_forecasts WHERE generated_at < to_timestamp($1) LIMIT $2)
                """, now - settings.FORECAST_RETENTION_DAYS * 86400)
    except Exception as e:
        logger.error(f"Retention clean-up failed: {e}")
        return removed
    if any(removed.values()):
        logger.info(f"Retention removed {removed['telemetry']} telemetry and "
                    f"{removed['flood_forecasts']} forecast rows.")
    return removed


async def retention_worker(interval_sec: float = PRUNE_INTERVAL_SEC):
    while True:
        await prune_old_rows()
        await asyncio.sleep(interval_sec)
