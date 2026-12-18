"""
Additive PostgreSQL repository for FloodCast predictions.
Preserves existing telemetry and alerts schemas without alteration.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional
from app.db.buffer import _FORECAST_INSERT, _forecast_record
from app.db.connection import get_pool

logger = logging.getLogger("db.forecasts_repo")


async def ensure_forecasts_table():
    """Creates the additive flood_forecasts table and index if PostgreSQL is online."""
    pool = get_pool()
    if not pool:
        return
    try:
        async with pool.acquire() as conn:
            await conn.execute("""
                CREATE TABLE IF NOT EXISTS flood_forecasts (
                    id BIGSERIAL PRIMARY KEY,
                    pole_id INT NOT NULL,
                    model_version VARCHAR(64) NOT NULL,
                    forecast_status VARCHAR(32) NOT NULL,
                    current_depth_cm DOUBLE PRECISION,
                    pred_5m_cm DOUBLE PRECISION,
                    pred_10m_cm DOUBLE PRECISION,
                    pred_15m_cm DOUBLE PRECISION,
                    rise_rate_cm_per_min DOUBLE PRECISION,
                    site_threshold_cm DOUBLE PRECISION,
                    escalation_warning BOOLEAN DEFAULT FALSE,
                    generated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
                );
            """)
            await conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_flood_forecasts_pole_time ON flood_forecasts(pole_id, generated_at DESC);"
            )
            # Retention deletes by age across all nodes
            await conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_flood_forecasts_time ON flood_forecasts(generated_at);"
            )
    except Exception as exc:
        logger.warning(f"Could not initialize flood_forecasts table: {exc}")


async def record_forecast(forecast: Dict[str, Any]):
    """Writes one forecast straight away. Ingestion queues them with `buffer_forecast` instead."""
    pool = get_pool()
    if not pool:
        return
    try:
        async with pool.acquire() as conn:
            await conn.execute(_FORECAST_INSERT, *_forecast_record(forecast))
    except Exception as exc:
        logger.debug(f"Forecast DB persistence skipped: {exc}")


async def get_recent_forecasts(pole_id: Optional[int] = None, limit: int = 50) -> List[Dict[str, Any]]:
    pool = get_pool()
    if not pool:
        return []
    try:
        async with pool.acquire() as conn:
            if pole_id is not None:
                rows = await conn.fetch(
                    """
                    SELECT pole_id, model_version, forecast_status, current_depth_cm,
                           pred_5m_cm, pred_10m_cm, pred_15m_cm, rise_rate_cm_per_min,
                           site_threshold_cm, escalation_warning, generated_at
                    FROM flood_forecasts
                    WHERE pole_id = $1
                    ORDER BY generated_at DESC
                    LIMIT $2
                    """,
                    pole_id,
                    limit,
                )
            else:
                rows = await conn.fetch(
                    """
                    SELECT pole_id, model_version, forecast_status, current_depth_cm,
                           pred_5m_cm, pred_10m_cm, pred_15m_cm, rise_rate_cm_per_min,
                           site_threshold_cm, escalation_warning, generated_at
                    FROM flood_forecasts
                    ORDER BY generated_at DESC
                    LIMIT $1
                    """,
                    limit,
                )
            result = []
            for r in rows:
                item = dict(r)
                if item.get("generated_at"):
                    item["generated_at"] = item["generated_at"].isoformat()
                result.append(item)
            return result
    except Exception as exc:
        logger.debug(f"Could not query flood_forecasts: {exc}")
        return []
