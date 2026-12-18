import datetime
import logging
from typing import Any, Dict, List, Optional, Tuple
from app.db.connection import get_pool

logger = logging.getLogger("db.alerts_repo")

VALID_ALERT_STATUSES = {"UNRESOLVED", "ASSIGNED", "IN_PROGRESS", "RESOLVED"}
OPEN_STATUSES = {"UNRESOLVED", "ASSIGNED", "IN_PROGRESS"}

_ALERT_COLUMNS = """
    id, pole_id, alert_type, severity, title, description,
    trigger_value, unit, status, assigned_to, assigned_at, notes,
    triggered_at, updated_at, resolved_at, resolved_by
"""


def _stream_condition(stream: Optional[str], args: List[Any]) -> Optional[str]:
    """Alerts stored before sources were tracked count as hardware alerts."""
    if not stream:
        return None
    args.append(stream)
    return f"(source = ${len(args)} OR source IS NULL)"


def _serialize_alert(row) -> Dict[str, Any]:
    item = dict(row)
    for ts_key in ("triggered_at", "assigned_at", "updated_at", "resolved_at"):
        if item.get(ts_key):
            item[ts_key] = item[ts_key].isoformat()
    return item


NEW, DUPLICATE, UNAVAILABLE = "new", "duplicate", "unavailable"


async def store_alert(
    pole_id: int,
    alert_type: str,
    severity: str,
    title: str,
    description: str,
    trigger_value: Optional[float] = None,
    unit: str = "",
    source: Optional[str] = None
) -> Tuple[str, Optional[Dict[str, Any]]]:
    """
    Inserts an alert unless one is already open (UNRESOLVED, ASSIGNED, IN_PROGRESS)
    for this pole, type and stream. Says whether it was new, a duplicate, or could
    not be checked because the database is unavailable.
    """
    pool = get_pool()
    if not pool:
        return UNAVAILABLE, None

    try:
        async with pool.acquire() as conn:
            existing = await conn.fetchrow("""
                SELECT id FROM alerts
                WHERE pole_id = $1 AND alert_type = $2
                  AND status IN ('UNRESOLVED', 'ASSIGNED', 'IN_PROGRESS')
                  AND source IS NOT DISTINCT FROM $3
                LIMIT 1
            """, pole_id, alert_type, source)
            if existing:
                return DUPLICATE, None

            row = await conn.fetchrow(f"""
                INSERT INTO alerts (
                    pole_id, alert_type, severity, title, description,
                    trigger_value, unit, status, triggered_at, updated_at, source
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'UNRESOLVED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, $8)
                RETURNING {_ALERT_COLUMNS}
            """, pole_id, alert_type, severity, title, description, trigger_value, unit, source)
            return NEW, _serialize_alert(row)
    except Exception as e:
        logger.error(f"Failed to record alert: {e}")
        return UNAVAILABLE, None


async def record_alert_if_new(*args, **kwargs) -> Optional[Dict[str, Any]]:
    """The stored alert when it is new; None for a duplicate or without a database."""
    _, alert = await store_alert(*args, **kwargs)
    return alert


def _time_conditions(start: Optional[datetime.datetime], end: Optional[datetime.datetime],
                     conditions: List[str], args: List[Any]):
    if start is not None:
        args.append(start)
        conditions.append(f"triggered_at >= ${len(args)}")
    if end is not None:
        args.append(end)
        conditions.append(f"triggered_at <= ${len(args)}")


async def get_alert_summary(
    start: Optional[datetime.datetime] = None,
    end: Optional[datetime.datetime] = None,
    pole_id: Optional[int] = None,
    stream: Optional[str] = None,
) -> Dict[str, Any]:
    """Alert counts by severity, status and type for a time window and, optionally, one node."""
    summary: Dict[str, Any] = {"total": 0, "open": 0, "by_severity": {}, "by_status": {}, "by_type": {}}
    pool = get_pool()
    if not pool:
        return {**summary, "database_connected": False}

    conditions: List[str] = []
    args: List[Any] = []
    _time_conditions(start, end, conditions, args)
    if pole_id is not None:
        args.append(pole_id)
        conditions.append(f"pole_id = ${len(args)}")
    stream_clause = _stream_condition(stream, args)
    if stream_clause:
        conditions.append(stream_clause)
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    try:
        async with pool.acquire() as conn:
            rows = await conn.fetch(
                f"SELECT severity, status, alert_type, COUNT(*) AS n FROM alerts{where}"
                " GROUP BY severity, status, alert_type",
                *args,
            )
    except Exception as e:
        logger.error(f"Failed to summarise alerts: {e}")
        return {**summary, "database_connected": False}
    for r in rows:
        n = r["n"]
        summary["total"] += n
        if r["status"] in OPEN_STATUSES:
            summary["open"] += n
        for key, value in (("by_severity", r["severity"]), ("by_status", r["status"]), ("by_type", r["alert_type"])):
            summary[key][value] = summary[key].get(value, 0) + n
    return {**summary, "database_connected": True}


async def get_alerts(
    status: Optional[str] = None,
    pole_id: Optional[int] = None,
    severity: Optional[str] = None,
    limit: int = 200,
    stream: Optional[str] = None,
    start: Optional[datetime.datetime] = None,
    end: Optional[datetime.datetime] = None,
) -> List[Dict[str, Any]]:
    """Queries alerts with optional filtering."""
    pool = get_pool()
    if not pool:
        return []

    try:
        async with pool.acquire() as conn:
            query = f"SELECT {_ALERT_COLUMNS} FROM alerts"
            conditions, args, idx = [], [], 1
            if status and status.upper() != "ALL":
                norm = status.upper()
                if norm == "OPEN":
                    conditions.append("status IN ('UNRESOLVED', 'ASSIGNED', 'IN_PROGRESS')")
                else:
                    conditions.append(f"status = ${idx}")
                    args.append(norm)
                    idx += 1
            if pole_id is not None:
                conditions.append(f"pole_id = ${idx}")
                args.append(pole_id)
                idx += 1
            if severity and severity.lower() != "all":
                conditions.append(f"severity = ${idx}")
                args.append(severity.lower())
                idx += 1
            stream_clause = _stream_condition(stream, args)
            if stream_clause:
                conditions.append(stream_clause)
            _time_conditions(start, end, conditions, args)
            idx = len(args) + 1

            if conditions:
                query += " WHERE " + " AND ".join(conditions)

            query += f" ORDER BY triggered_at DESC LIMIT ${idx}"
            args.append(limit)

            rows = await conn.fetch(query, *args)
            return [_serialize_alert(r) for r in rows]
    except Exception as e:
        logger.error(f"Failed to fetch alerts: {e}")
        return []


async def assign_alert(
    alert_id: int,
    assigned_to: str,
    notes: Optional[str] = None
) -> Optional[Dict[str, Any]]:
    """Assigns an alert to a field technician/responder and sets status to ASSIGNED."""
    pool = get_pool()
    if not pool:
        return None

    try:
        async with pool.acquire() as conn:
            row = await conn.fetchrow(f"""
                UPDATE alerts
                SET status = CASE WHEN status = 'UNRESOLVED' THEN 'ASSIGNED' ELSE status END,
                    assigned_to = $1,
                    assigned_at = COALESCE(assigned_at, CURRENT_TIMESTAMP),
                    notes = COALESCE($2, notes),
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $3
                RETURNING {_ALERT_COLUMNS}
            """, assigned_to, notes, alert_id)
            return _serialize_alert(row) if row else None
    except Exception as e:
        logger.error(f"Failed to assign alert {alert_id}: {e}")
        return None


async def update_alert_status(
    alert_id: int,
    status: str,
    operator: Optional[str] = None,
    notes: Optional[str] = None
) -> Optional[Dict[str, Any]]:
    """Updates an alert along the UNRESOLVED -> ASSIGNED -> IN_PROGRESS -> RESOLVED workflow."""
    norm_status = status.upper().strip()
    if norm_status not in VALID_ALERT_STATUSES:
        raise ValueError(f"Unsupported alert status: {status}")

    pool = get_pool()
    if not pool:
        return None

    try:
        async with pool.acquire() as conn:
            if norm_status == "RESOLVED":
                row = await conn.fetchrow(f"""
                    UPDATE alerts
                    SET status = 'RESOLVED',
                        resolved_at = CURRENT_TIMESTAMP,
                        resolved_by = COALESCE($1, resolved_by, 'Operator'),
                        notes = COALESCE($2, notes),
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $3
                    RETURNING {_ALERT_COLUMNS}
                """, operator, notes, alert_id)
            else:
                row = await conn.fetchrow(f"""
                    UPDATE alerts
                    SET status = $1,
                        assigned_to = COALESCE($2, assigned_to),
                        assigned_at = CASE WHEN $2 IS NOT NULL AND assigned_at IS NULL THEN CURRENT_TIMESTAMP ELSE assigned_at END,
                        notes = COALESCE($3, notes),
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $4
                    RETURNING {_ALERT_COLUMNS}
                """, norm_status, operator, notes, alert_id)
            return _serialize_alert(row) if row else None
    except Exception as e:
        logger.error(f"Failed to update alert {alert_id} status to {norm_status}: {e}")
        return None


async def resolve_alert(alert_id: int, resolved_by: str = "Operator") -> Optional[Dict[str, Any]]:
    """Marks a single alert as RESOLVED."""
    return await update_alert_status(alert_id, "RESOLVED", operator=resolved_by)


async def resolve_multiple_alerts(alert_ids: List[int], resolved_by: str = "Operator") -> List[Dict[str, Any]]:
    """Marks multiple open alerts as RESOLVED."""
    pool = get_pool()
    if not pool or not alert_ids:
        return []

    try:
        async with pool.acquire() as conn:
            rows = await conn.fetch(f"""
                UPDATE alerts
                SET status = 'RESOLVED',
                    resolved_at = CURRENT_TIMESTAMP,
                    resolved_by = $1,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ANY($2::bigint[]) AND status != 'RESOLVED'
                RETURNING {_ALERT_COLUMNS}
            """, resolved_by, alert_ids)
            return [_serialize_alert(r) for r in rows]
    except Exception as e:
        logger.error(f"Failed to resolve multiple alerts: {e}")
        return []


async def resolve_all_alerts(
    pole_id: Optional[int] = None,
    resolved_by: str = "Operator",
    stream: Optional[str] = None
) -> int:
    """Resolves all active open alerts."""
    pool = get_pool()
    if not pool:
        return 0

    try:
        async with pool.acquire() as conn:
            query = """
                UPDATE alerts
                SET status = 'RESOLVED',
                    resolved_at = CURRENT_TIMESTAMP,
                    resolved_by = $1,
                    updated_at = CURRENT_TIMESTAMP
                WHERE status != 'RESOLVED'
            """
            args: List[Any] = [resolved_by]
            if pole_id is not None:
                query += " AND pole_id = $2"
                args.append(pole_id)
            stream_clause = _stream_condition(stream, args)
            if stream_clause:
                query += f" AND {stream_clause}"
            result = await conn.execute(query, *args)
            parts = result.split()
            return int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    except Exception as e:
        logger.error(f"Failed to resolve all alerts: {e}")
        return 0


async def clear_all_alerts():
    """Truncates alerts table."""
    pool = get_pool()
    if pool:
        try:
            async with pool.acquire() as conn:
                await conn.execute("TRUNCATE TABLE alerts;")
                logger.info("Alerts table truncated.")
        except Exception as e:
            logger.error(f"Failed to truncate alerts: {e}")
