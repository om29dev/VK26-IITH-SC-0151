"""
In-memory write buffers for telemetry and FloodCast forecasts, flushed to
PostgreSQL in multi-row transactions by one background worker.

While the database is unreachable the buffers keep the newest packets up to
`BATCH_BUFFER_CAP` and drop the oldest. A batch that fails because the
connection broke goes back to the front of the queue; a batch PostgreSQL
rejects as bad data is logged and dropped, so one bad row cannot block the rest.
"""
import asyncio
import logging
import time
import weakref
from typing import Any, Dict, List, Optional, Tuple

import asyncpg

from app.core.config import settings

logger = logging.getLogger("db.buffer")

_batch_buffer: List[Dict[str, Any]] = []
_forecast_buffer: List[Dict[str, Any]] = []
# (pole, bucket) of the last forecast queued per pole, so one is stored per time bucket
_last_forecast_bucket: Dict[int, int] = {}
# One lock per event loop: an asyncio.Lock that has ever been contended belongs to its loop
_locks: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]" = weakref.WeakKeyDictionary()
_dropped = 0

# Errors after which the same rows can succeed once the connection is back
_TRANSIENT_ERRORS: Tuple[type, ...] = (
    OSError,
    asyncio.TimeoutError,
    asyncpg.exceptions.InterfaceError,
    asyncpg.exceptions.ConnectionDoesNotExistError,
    asyncpg.exceptions.PostgresConnectionError,
    asyncpg.exceptions.CannotConnectNowError,
    asyncpg.exceptions.TooManyConnectionsError,
    asyncpg.exceptions.AdminShutdownError,
)

_TELEMETRY_INSERT = """
    INSERT INTO telemetry (
        seq, timestamp, pole_id, mesh_node_id,
        temperature, humidity, water_depth, distance, rise_rate, us_quality,
        is_upright, voltage, current_a, power, energy, frequency, pf,
        mq2, mq7, mq135, mq136,
        accel_x, accel_y, accel_z, gyro_x, gyro_y, gyro_z, pitch, roll, tilt_angle,
        mpu_temperature, fire_combustion_index,
        spikes_rejected, battery_v, battery_pct,
        uptime_s, mesh_nodes,
        anomaly_score, is_ml_anomaly,
        status, source
    ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
        $21, $22, $23, $24, $25, $26, $27, $28, $29, $30,
        $31, $32, $33, $34, $35, $36, $37, $38, $39, $40, $41
    )
"""

_FORECAST_INSERT = """
    INSERT INTO flood_forecasts (
        pole_id, model_version, forecast_status,
        current_depth_cm, pred_5m_cm, pred_10m_cm, pred_15m_cm,
        rise_rate_cm_per_min, site_threshold_cm, escalation_warning
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
"""


def _lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _locks.get(loop)
    if lock is None:
        lock = _locks[loop] = asyncio.Lock()
    return lock


def _cap(queue: List[Dict[str, Any]], name: str):
    global _dropped
    overflow = len(queue) - max(1, settings.BATCH_BUFFER_CAP)
    if overflow > 0:
        del queue[:overflow]
        if _dropped == 0:
            logger.warning(
                f"The {name} buffer is full ({settings.BATCH_BUFFER_CAP} rows) while PostgreSQL is "
                "unavailable; the oldest rows are being dropped."
            )
        _dropped += overflow


def dropped_count() -> int:
    """Rows dropped from the buffers since start-up because the database was away."""
    return _dropped


def pending_count() -> int:
    return len(_batch_buffer) + len(_forecast_buffer)


def _telemetry_record(p: Dict[str, Any]) -> tuple:
    return (
        p.get("seq", 0),
        float(p.get("timestamp", 0.0)),
        int(p.get("pole_id", 1)),
        p.get("mesh_node_id"),
        p.get("temperature"),
        p.get("humidity"),
        p.get("water_depth"),
        p.get("distance"),
        p.get("rise_rate"),
        p.get("us_quality"),
        p.get("is_upright"),
        p.get("voltage"),
        p.get("current_a"),
        p.get("power"),
        p.get("energy"),
        p.get("frequency"),
        p.get("pf"),
        p.get("mq2"),
        p.get("mq7"),
        p.get("mq135"),
        p.get("mq136"),
        p.get("accel_x"),
        p.get("accel_y"),
        p.get("accel_z"),
        p.get("gyro_x"),
        p.get("gyro_y"),
        p.get("gyro_z"),
        p.get("pitch"),
        p.get("roll"),
        p.get("tilt_angle"),
        p.get("mpu_temperature"),
        p.get("fire_combustion_index"),
        p.get("spikes_rejected"),
        p.get("battery_v"),
        p.get("battery_pct"),
        p.get("uptime_s"),
        p.get("mesh_nodes"),
        p.get("anomaly_score"),
        bool(p.get("is_ml_anomaly", False)),
        p.get("status", "NORMAL"),
        p.get("source", "SERIAL"),
    )


def _forecast_record(forecast: Dict[str, Any]) -> tuple:
    horizons = forecast.get("forecast") or {}
    return (
        int(forecast.get("pole_id", 1)),
        str(forecast.get("model_version", "floodcast-xgb-v1")),
        str(forecast.get("forecast_status", "MODEL_UNAVAILABLE")),
        forecast.get("current_depth_cm"),
        horizons.get("5_minutes"),
        horizons.get("10_minutes"),
        horizons.get("15_minutes"),
        forecast.get("rise_rate_cm_per_minute"),
        forecast.get("site_warning_threshold_cm"),
        bool(forecast.get("escalation_warning", False)),
    )


async def buffer_insert_telemetry(packet: Dict[str, Any]):
    """Decoupled high-speed ingestion: pushes packet into in-memory queue."""
    async with _lock():
        _batch_buffer.append(packet)
        _cap(_batch_buffer, "telemetry")
        if len(_batch_buffer) >= settings.BATCH_MAX_SIZE:
            await _flush_locked()


def buffer_forecast(forecast: Dict[str, Any], timestamp: Optional[float] = None) -> bool:
    """
    Queues a forecast unless one for the same node is already queued or stored for
    this time bucket. Returns True when it was queued.
    """
    pole_id = int(forecast.get("pole_id", 1))
    interval = max(1.0, settings.FORECAST_PERSIST_INTERVAL_SEC)
    bucket = int((timestamp if timestamp is not None else time.time()) // interval)
    if _last_forecast_bucket.get(pole_id) == bucket:
        return False
    _last_forecast_bucket[pole_id] = bucket
    _forecast_buffer.append(forecast)
    _cap(_forecast_buffer, "forecast")
    return True


async def _write(queue: List[Dict[str, Any]], sql: str, to_record, name: str) -> List[Dict[str, Any]]:
    """Writes one queue. Returns what has to be tried again."""
    from app.db.connection import get_pool

    pool = get_pool()
    if not queue or not pool:
        return queue
    try:
        records = [to_record(p) for p in queue]
    except (TypeError, ValueError) as e:
        logger.error(f"Dropping {len(queue)} {name} rows that cannot be stored: {e}")
        return []
    try:
        async with pool.acquire() as conn:
            await conn.executemany(sql, records)
        return []
    except _TRANSIENT_ERRORS as e:
        logger.warning(f"Keeping {len(records)} {name} rows to retry; the database write failed: {e}")
        return queue
    except Exception as e:
        logger.error(f"Dropping {len(records)} {name} rows PostgreSQL rejected: {e}")
        return []


async def _flush_locked():
    global _batch_buffer, _forecast_buffer
    telemetry, _batch_buffer = _batch_buffer, []
    forecasts, _forecast_buffer = _forecast_buffer, []
    retry = await _write(telemetry, _TELEMETRY_INSERT, _telemetry_record, "telemetry")
    # Packets that arrived during the write go after the ones being retried
    _batch_buffer = retry + _batch_buffer
    _cap(_batch_buffer, "telemetry")
    retry = await _write(forecasts, _FORECAST_INSERT, _forecast_record, "forecast")
    _forecast_buffer = retry + _forecast_buffer
    _cap(_forecast_buffer, "forecast")


async def flush_buffer_now():
    """Writes everything buffered in multi-row transactions."""
    async with _lock():
        await _flush_locked()


async def batch_flush_worker():
    """Background worker periodically flushing any uncommitted records."""
    logger.info(f"Telemetry batch flusher running every {settings.BATCH_INTERVAL_SEC}s")
    while True:
        try:
            await asyncio.sleep(settings.BATCH_INTERVAL_SEC)
            await flush_buffer_now()
        except asyncio.CancelledError:
            # close_db() flushes once more after the worker has ended
            raise
        except Exception as e:
            logger.error(f"Batch flush worker error: {e}")


def clear_buffer():
    """Wipes buffered memory records cleanly."""
    global _batch_buffer, _forecast_buffer, _dropped
    _batch_buffer = []
    _forecast_buffer = []
    _last_forecast_bucket.clear()
    _dropped = 0
