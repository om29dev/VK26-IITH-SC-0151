import logging
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple
from app.db.connection import get_pool
from app.db.buffer import clear_buffer

logger = logging.getLogger("db.telemetry_repo")

_TELEMETRY_COLUMNS = """
    seq, timestamp, pole_id, mesh_node_id,
    temperature, humidity, water_depth, distance, rise_rate, us_quality,
    is_upright, voltage, current_a, power, energy, frequency, pf,
    mq2, mq7, mq135, mq136,
    accel_x, accel_y, accel_z, gyro_x, gyro_y, gyro_z, pitch, roll, tilt_angle,
    mpu_temperature, fire_combustion_index,
    spikes_rejected, battery_v, battery_pct,
    uptime_s, mesh_nodes,
    anomaly_score, is_ml_anomaly, status, source, created_at
"""


_STREAM_PREFIXES = {"serial": "SERIAL%", "mqtt": "MQTT%"}


def _add_stream_filter(stream: Optional[str], conditions: List[str], args: List[Any]):
    """Keeps the rows of one stream out of the views of another."""
    if stream in _STREAM_PREFIXES:
        args.append(_STREAM_PREFIXES[stream])
        conditions.append(f"source LIKE ${len(args)}")


async def get_recent_telemetry(
    limit: int = 200,
    pole_id: Optional[int] = None,
    since_timestamp: Optional[float] = None,
    stream: Optional[str] = None
) -> List[Dict[str, Any]]:
    """Fetches latest telemetry rows ordered chronologically for frontend hydration."""
    pool = get_pool()
    if not pool:
        return []

    try:
        async with pool.acquire() as conn:
            query = f"SELECT {_TELEMETRY_COLUMNS} FROM telemetry"
            conditions, args, idx = [], [], 1
            if pole_id is not None:
                conditions.append(f"pole_id = ${idx}")
                args.append(pole_id)
                idx += 1
            if since_timestamp is not None:
                conditions.append(f"timestamp >= ${idx}")
                args.append(since_timestamp)
                idx += 1
            _add_stream_filter(stream, conditions, args)

            if conditions:
                query += " WHERE " + " AND ".join(conditions)

            query += f" ORDER BY id DESC LIMIT ${len(args) + 1}"
            args.append(limit)

            rows = await conn.fetch(query, *args)
            result = []
            for r in reversed(rows):
                item = dict(r)
                if item.get("created_at"):
                    item["created_at"] = item["created_at"].isoformat()
                result.append(item)
            return result
    except Exception as e:
        logger.error(f"Error querying recent telemetry: {e}")
        return []


# Columns the history may be sorted by; the API name maps to SQL
SORTABLE_COLUMNS = {
    "timestamp": "t.timestamp",
    "recorded_at": "t.timestamp",
    "node": "COALESCE(n.number, t.pole_id)",
    "pole_id": "t.pole_id",
    "sequence": "t.seq",
    "seq": "t.seq",
    "voltage": "t.voltage",
    "temperature": "t.temperature",
    "humidity": "t.humidity",
    "current_a": "t.current_a",
    "power": "t.power",
    "energy": "t.energy",
    "frequency": "t.frequency",
    "pf": "t.pf",
    "mq2": "t.mq2",
    "mq7": "t.mq7",
    "mq135": "t.mq135",
    "mq136": "t.mq136",
    "tilt_angle": "t.tilt_angle",
    "water_depth": "t.water_depth",
    "distance": "t.distance",
    "rise_rate": "t.rise_rate",
    "us_quality": "t.us_quality",
    "spikes_rejected": "t.spikes_rejected",
    "battery_pct": "t.battery_pct",
    "battery_v": "t.battery_v",
    "anomaly_score": "t.anomaly_score",
    "status": "t.status",
    "source": "t.source",
}

_HISTORY_FROM = "FROM telemetry t LEFT JOIN nodes n ON n.uid = t.pole_id"
_HISTORY_COLUMNS = ", ".join(f"t.{c.strip()}" for c in _TELEMETRY_COLUMNS.split(",") if c.strip())


def _history_where(
    pole_id: Optional[int] = None,
    since_timestamp: Optional[float] = None,
    until_timestamp: Optional[float] = None,
    is_upright: Optional[bool] = None,
    stream: Optional[str] = None,
    q: Optional[str] = None,
) -> Tuple[str, List[Any]]:
    conditions: List[str] = []
    args: List[Any] = []

    def add(sql: str, value: Any):
        args.append(value)
        conditions.append(sql.replace("$?", f"${len(args)}"))

    if pole_id is not None:
        add("t.pole_id = $?", pole_id)
    if since_timestamp is not None:
        add("t.timestamp >= $?", float(since_timestamp))
    if until_timestamp is not None:
        add("t.timestamp <= $?", float(until_timestamp))
    if is_upright is not None:
        add("t.is_upright = $?", is_upright)
    if stream in _STREAM_PREFIXES:
        add("t.source LIKE $?", _STREAM_PREFIXES[stream])
    text = (q or "").strip()
    if text:
        # Match the node's name or number, the source, the status or the sequence
        escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        args += [f"%{escaped}%", text]
        like, exact = f"${len(args) - 1}", f"${len(args)}"
        conditions.append(
            f"(n.name ILIKE {like} OR t.source ILIKE {like} OR t.status ILIKE {like}"
            f" OR CAST(COALESCE(n.number, t.pole_id) AS TEXT) = {exact} OR CAST(t.seq AS TEXT) = {exact})"
        )
    return (f" WHERE {' AND '.join(conditions)}" if conditions else ""), args


def _order_by(sort_by: Optional[str], sort_dir: Optional[str]) -> str:
    column = SORTABLE_COLUMNS.get((sort_by or "timestamp").lower())
    if column is None:
        raise ValueError(f"Cannot sort by '{sort_by}'. Use one of: {', '.join(sorted(SORTABLE_COLUMNS))}.")
    direction = (sort_dir or "desc").lower()
    if direction not in ("asc", "desc"):
        raise ValueError("sort_dir must be 'asc' or 'desc'.")
    nulls = "NULLS LAST" if direction == "desc" else "NULLS FIRST"
    # The id breaks ties so paging never repeats or skips a row
    return f"ORDER BY {column} {direction.upper()} {nulls}, t.id {direction.upper()}"


def _row_out(record) -> Dict[str, Any]:
    item = dict(record)
    if item.get("created_at"):
        item["created_at"] = item["created_at"].isoformat()
    return item


async def get_telemetry_history(
    limit: int = 100,
    offset: int = 0,
    pole_id: Optional[int] = None,
    since_timestamp: Optional[float] = None,
    until_timestamp: Optional[float] = None,
    is_upright: Optional[bool] = None,
    stream: Optional[str] = None,
    q: Optional[str] = None,
    sort_by: Optional[str] = None,
    sort_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """One page of history plus the total, with search, filters and sort applied in SQL."""
    order = _order_by(sort_by, sort_dir)
    empty = {"data": [], "total": 0, "limit": limit, "offset": offset}
    pool = get_pool()
    if not pool:
        return empty

    where, args = _history_where(pole_id, since_timestamp, until_timestamp, is_upright, stream, q)
    try:
        async with pool.acquire() as conn:
            total = await conn.fetchval(f"SELECT COUNT(*) {_HISTORY_FROM}{where}", *args)
            rows = await conn.fetch(
                f"SELECT {_HISTORY_COLUMNS} {_HISTORY_FROM}{where} {order}"
                f" LIMIT ${len(args) + 1} OFFSET ${len(args) + 2}",
                *args, limit, offset,
            )
        return {"data": [_row_out(r) for r in rows], "total": total, "limit": limit, "offset": offset}
    except Exception as e:
        logger.error(f"Error querying telemetry history: {e}")
        return empty


async def iter_telemetry_history(
    pole_id: Optional[int] = None,
    since_timestamp: Optional[float] = None,
    until_timestamp: Optional[float] = None,
    is_upright: Optional[bool] = None,
    stream: Optional[str] = None,
    q: Optional[str] = None,
    sort_by: Optional[str] = None,
    sort_dir: Optional[str] = None,
    limit: Optional[int] = None,
) -> AsyncIterator[Dict[str, Any]]:
    """Every matching row through a server-side cursor, so an export of any size stays in bounded memory."""
    order = _order_by(sort_by, sort_dir)
    pool = get_pool()
    if not pool:
        return
    where, args = _history_where(pole_id, since_timestamp, until_timestamp, is_upright, stream, q)
    query = f"SELECT {_HISTORY_COLUMNS} {_HISTORY_FROM}{where} {order}"
    if limit is not None:
        args.append(limit)
        query += f" LIMIT ${len(args)}"
    async with pool.acquire() as conn:
        async with conn.transaction(readonly=True):
            async for record in conn.cursor(query, *args, prefetch=500):
                yield _row_out(record)


async def get_telemetry_stats(
    since_timestamp: Optional[float] = None,
    until_timestamp: Optional[float] = None,
    pole_id: Optional[int] = None,
    stream: Optional[str] = None
) -> Dict[str, Any]:
    """Aggregates min, max, avg statistics for impact and audit analysis."""
    pool = get_pool()
    if not pool:
        return {"poles": {}, "sample_count": 0}

    try:
        async with pool.acquire() as conn:
            conditions, args, idx = [], [], 1
            if pole_id is not None:
                conditions.append(f"pole_id = ${idx}")
                args.append(pole_id)
                idx += 1
            if since_timestamp is not None:
                conditions.append(f"timestamp >= ${idx}")
                args.append(since_timestamp)
                idx += 1
            if until_timestamp is not None:
                conditions.append(f"timestamp <= ${idx}")
                args.append(until_timestamp)
                idx += 1
            _add_stream_filter(stream, conditions, args)

            where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
            query = f"""
                SELECT
                    pole_id, COUNT(*) as sample_count,
                    MIN(water_depth) as min_depth, MAX(water_depth) as max_depth, AVG(water_depth) as avg_depth,
                    MIN(voltage) as min_voltage, MAX(voltage) as max_voltage, AVG(voltage) as avg_voltage,
                    MIN(current_a) as min_current_a, MAX(current_a) as max_current_a, AVG(current_a) as avg_current_a,
                    MIN(power) as min_power, MAX(power) as max_power, AVG(power) as avg_power,
                    MIN(energy) as min_energy, MAX(energy) as max_energy, AVG(energy) as avg_energy,
                    MIN(frequency) as min_frequency, MAX(frequency) as max_frequency, AVG(frequency) as avg_frequency,
                    MIN(pf) as min_pf, MAX(pf) as max_pf, AVG(pf) as avg_pf,
                    MIN(temperature) as min_temperature, MAX(temperature) as max_temperature, AVG(temperature) as avg_temperature,
                    MIN(humidity) as min_humidity, MAX(humidity) as max_humidity, AVG(humidity) as avg_humidity,
                    MIN(mq2) as min_mq2, MAX(mq2) as max_mq2, AVG(mq2) as avg_mq2,
                    MIN(mq7) as min_mq7, MAX(mq7) as max_mq7, AVG(mq7) as avg_mq7,
                    MIN(mq135) as min_mq135, MAX(mq135) as max_mq135, AVG(mq135) as avg_mq135,
                    MIN(mq136) as min_mq136, MAX(mq136) as max_mq136, AVG(mq136) as avg_mq136,
                    MIN(tilt_angle) as min_tilt_angle, MAX(tilt_angle) as max_tilt_angle, AVG(tilt_angle) as avg_tilt_angle,
                    MIN(fire_combustion_index) as min_fire_combustion_index,
                    MAX(fire_combustion_index) as max_fire_combustion_index,
                    AVG(fire_combustion_index) as avg_fire_combustion_index,
                    MIN(battery_pct) as min_battery_pct, MAX(battery_pct) as max_battery_pct, AVG(battery_pct) as avg_battery_pct,
                    MIN(us_quality) as min_us_quality, MAX(us_quality) as max_us_quality, AVG(us_quality) as avg_us_quality,
                    MAX(anomaly_score) as max_anomaly_score,
                    SUM(CASE WHEN is_upright = false THEN 1 ELSE 0 END) as tilt_incident_count,
                    SUM(CASE WHEN is_ml_anomaly = true THEN 1 ELSE 0 END) as ml_anomaly_count
                FROM telemetry
                {where}
                GROUP BY pole_id ORDER BY pole_id ASC
            """
            rows = await conn.fetch(query, *args)
            poles, total_samples = {}, 0
            for r in rows:
                p_id = r["pole_id"]
                s_count = r["sample_count"]
                total_samples += s_count
                poles[p_id] = {
                    "sample_count": s_count,
                    "tilt_incidents": r["tilt_incident_count"],
                    "ml_anomalies": r["ml_anomaly_count"],
                    "max_anomaly_score": r["max_anomaly_score"],
                    "water_depth": {
                        "min": r["min_depth"],
                        "max": r["max_depth"],
                        "avg": round(r["avg_depth"], 2) if r["avg_depth"] is not None else None,
                    },
                    "voltage": {
                        "min": r["min_voltage"],
                        "max": r["max_voltage"],
                        "avg": round(r["avg_voltage"], 2) if r["avg_voltage"] is not None else None,
                    },
                    **{
                        key: {
                            "min": r[f"min_{key}"],
                            "max": r[f"max_{key}"],
                            "avg": round(r[f"avg_{key}"], 2) if r[f"avg_{key}"] is not None else None,
                        }
                        for key in (
                            "temperature", "humidity", "current_a", "power", "energy", "frequency", "pf",
                            "mq2", "mq7", "mq135", "mq136", "tilt_angle", "fire_combustion_index",
                        )
                    },
                    "battery_pct": {
                        "min": r["min_battery_pct"],
                        "max": r["max_battery_pct"],
                        "avg": round(r["avg_battery_pct"], 1) if r["avg_battery_pct"] is not None else None,
                    },
                    "us_quality": {
                        "min": r["min_us_quality"],
                        "max": r["max_us_quality"],
                        "avg": round(r["avg_us_quality"], 1) if r["avg_us_quality"] is not None else None,
                    },
                }
            return {"poles": poles, "sample_count": total_samples}
    except Exception as e:
        logger.error(f"Error querying telemetry stats: {e}")
        return {"poles": {}, "sample_count": 0}


async def get_telemetry_series(
    since_timestamp: float,
    bucket_seconds: float,
    pole_id: Optional[int] = None,
    stream: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Averages readings into fixed time buckets per pole, so a long range returns a
    bounded number of points covering all of it rather than only its newest rows.
    """
    pool = get_pool()
    if not pool:
        return []

    args: List[Any] = [float(bucket_seconds), float(since_timestamp)]
    conditions = ["timestamp >= $2"]
    if pole_id is not None:
        args.append(pole_id)
        conditions.append(f"pole_id = ${len(args)}")
    _add_stream_filter(stream, conditions, args)

    averaged = ", ".join(
        f"AVG({c}) AS {c}"
        for c in (
            "temperature", "humidity", "water_depth", "distance", "rise_rate", "us_quality",
            "voltage", "current_a", "power", "energy", "frequency", "pf",
            "mq2", "mq7", "mq135", "mq136",
            "accel_x", "accel_y", "accel_z", "gyro_x", "gyro_y", "gyro_z",
            "pitch", "roll", "tilt_angle", "mpu_temperature", "fire_combustion_index",
            "spikes_rejected", "battery_v", "battery_pct", "anomaly_score",
        )
    )
    query = f"""
        SELECT FLOOR(timestamp / $1::float8) * $1::float8 AS timestamp, pole_id, {averaged},
               BOOL_AND(is_upright) AS is_upright, BOOL_OR(is_ml_anomaly) AS is_ml_anomaly
        FROM telemetry
        WHERE {" AND ".join(conditions)}
        GROUP BY 1, pole_id
        ORDER BY 1, pole_id
    """
    try:
        async with pool.acquire() as conn:
            rows = await conn.fetch(query, *args)
        return [
            {k: (round(v, 3) if isinstance(v, float) and k != "timestamp" else v) for k, v in dict(r).items()}
            for r in rows
        ]
    except Exception as e:
        logger.error(f"Error querying telemetry series: {e}")
        return []


async def clear_telemetry():
    """Truncates telemetry table and flushes memory buffers."""
    clear_buffer()
    pool = get_pool()
    if pool:
        try:
            async with pool.acquire() as conn:
                await conn.execute("TRUNCATE TABLE telemetry;")
                logger.info("Telemetry records truncated.")
        except Exception as e:
            logger.error(f"Failed to truncate telemetry: {e}")
