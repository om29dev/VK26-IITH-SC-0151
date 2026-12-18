"""
API Router for PostgreSQL Telemetry Queries, CSV Exports, and Database Configuration.
"""
import datetime
import time
from typing import Literal, Optional
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
from fastapi.responses import StreamingResponse
from app.core.config import settings
from app.db import (
    get_recent_telemetry,
    clear_telemetry,
    clear_all_alerts,
    get_db_config,
    reconnect_db,
    get_telemetry_history,
    get_telemetry_stats,
    get_telemetry_series,
    iter_telemetry_history,
)
from app.connection_manager import ws_manager
from app.core.wire import iso_utc, to_wire
from app.db.nodes_repo import load_layout
from app.nodes import node_registry
from app.protocols.stream_source import stream_selector


MAX_RECENT_ROWS = 5000
MAX_PAGE_ROWS = 1000

CSV_COLUMNS = [
    "recorded_at", "node_id", "network", "sequence", "pole_structure",
    "temperature_c", "humidity_pct", "water_depth_cm", "distance_cm", "rise_rate_cm_min", "echo_confidence_pct",
    "ac_voltage_v", "current_a", "power_w", "energy_kwh", "frequency_hz", "power_factor",
    "mq2_ppm", "mq7_ppm", "mq135_ppm", "mq136_ppm",
    "pitch_deg", "roll_deg", "tilt_angle_deg", "fire_combustion_index",
    "spikes_rejected", "battery_pct", "battery_v",
    "anomaly_score", "is_anomaly",
]


def epoch(moment: Optional[datetime.datetime]) -> Optional[float]:
    """ISO 8601 query values; one without a zone is taken as UTC."""
    if moment is None:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=datetime.timezone.utc)
    return moment.timestamp()


def _later(a: Optional[float], b: Optional[float]) -> Optional[float]:
    return b if a is None else a if b is None else max(a, b)


def _earlier(a: Optional[float], b: Optional[float]) -> Optional[float]:
    return b if a is None else a if b is None else min(a, b)


def _csv_cell(value) -> str:
    if value is None:
        return ""
    text = str(value)
    # Quote anything a spreadsheet would split, and neutralise formula injection
    if text[:1] in ("=", "+", "-", "@") and not _is_number(text):
        text = "'" + text
    if any(ch in text for ch in ',"\r\n'):
        text = '"' + text.replace('"', '""') + '"'
    return text


def _is_number(text: str) -> bool:
    try:
        float(text)
        return True
    except ValueError:
        return False


def _csv_line(r) -> str:
    node = node_registry.get(r.get("pole_id"))
    upright = r.get("is_upright")
    structure = None if upright is None else ("Upright" if upright else "Tilted")
    return ",".join(_csv_cell(v) for v in (
        iso_utc(float(r.get("timestamp") or 0.0)),
        node.number if node else r.get("pole_id"),
        node.network if node else None,
        r.get("seq"),
        structure,
        r.get("temperature"),
        r.get("humidity"),
        r.get("water_depth"),
        r.get("distance"),
        r.get("rise_rate"),
        r.get("us_quality"),
        r.get("voltage"),
        r.get("current_a"),
        r.get("power"),
        r.get("energy"),
        r.get("frequency"),
        r.get("pf"),
        r.get("mq2"),
        r.get("mq7"),
        r.get("mq135"),
        r.get("mq136"),
        r.get("pitch"),
        r.get("roll"),
        r.get("tilt_angle"),
        r.get("fire_combustion_index"),
        r.get("spikes_rejected"),
        r.get("battery_pct"),
        r.get("battery_v"),
        r.get("anomaly_score"),
        r.get("is_ml_anomaly"),
    )) + "\n"


def _as_documents(rows):
    documents = []
    for row in rows:
        document = to_wire(row)
        document["stored_at"] = row.get("created_at")
        documents.append(document)
    return documents


class DatabaseConfigRequest(BaseModel):
    host: str
    port: int = 5432
    user: str
    password: str = ""
    database: str


def create_telemetry_router(serial_mgr):
    router = APIRouter(prefix="/api/telemetry", tags=["telemetry"])

    @router.get("/db-config")
    async def fetch_db_config():
        """Returns current active database connection configuration."""
        return get_db_config()

    @router.post("/db-config")
    async def update_db_config(req: DatabaseConfigRequest):
        """Tests credentials, reconnects pool, and updates backend .env."""
        try:
            result = await reconnect_db(
                host=req.host,
                port=req.port,
                user=req.user,
                # Left blank in the form: keep the password already configured
                password=req.password or settings.DB_PASSWORD,
                database=req.database,
            )
        except Exception as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        await load_layout(node_registry)
        await ws_manager.broadcast({"type": "NODES_CHANGED", **node_registry.as_dict()})
        return result

    @router.post("/reset")
    async def reset_telemetry():
        """Wipes PostgreSQL telemetry data, alerts, and clears memory buffers."""
        await clear_telemetry()
        await clear_all_alerts()
        serial_mgr.seq = 1
        await ws_manager.broadcast({"type": "TELEMETRY_RESET"})
        return {"status": "success", "message": "Telemetry and alerts database tables reset successfully."}

    @router.get("/recent")
    async def get_recent(
        limit: int = Query(200, ge=1, le=MAX_RECENT_ROWS),
        pole_id: Optional[int] = None,
        since_timestamp: Optional[float] = None
    ):
        data = await get_recent_telemetry(
            limit=limit, pole_id=pole_id, since_timestamp=since_timestamp, stream=stream_selector.active
        )
        return {"data": _as_documents(data)}

    @router.get("/series")
    async def get_series(
        since_timestamp: float,
        points: int = Query(240, ge=10, le=1000),
        pole_id: Optional[int] = None,
    ):
        """Time-bucketed averages covering the whole requested range."""
        bucket = max(1.0, (time.time() - since_timestamp) / points)
        data = await get_telemetry_series(
            since_timestamp, bucket, pole_id=pole_id, stream=stream_selector.active
        )
        return {"data": _as_documents(data), "bucket_seconds": bucket}

    @router.get("/history")
    async def get_history(
        limit: int = Query(50, ge=1, le=MAX_PAGE_ROWS),
        offset: int = Query(0, ge=0),
        pole_id: Optional[int] = None,
        since_timestamp: Optional[float] = None,
        until_timestamp: Optional[float] = None,
        is_upright: Optional[bool] = None,
        q: Optional[str] = Query(None, max_length=100, description="Node name or number, source, status or sequence"),
        sort_by: str = Query("timestamp", description="timestamp, node, voltage, current_a, water_depth, ..."),
        sort_dir: Literal["asc", "desc"] = "desc",
        start: Optional[datetime.datetime] = None,
        end: Optional[datetime.datetime] = None,
    ):
        """One page of history and the total, searched, filtered and sorted in the database."""
        try:
            page = await get_telemetry_history(
                limit=limit,
                offset=offset,
                pole_id=pole_id,
                since_timestamp=_later(since_timestamp, epoch(start)),
                until_timestamp=_earlier(until_timestamp, epoch(end)),
                is_upright=is_upright,
                stream=stream_selector.active,
                q=q,
                sort_by=sort_by,
                sort_dir=sort_dir,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        return {**page, "data": _as_documents(page["data"])}

    @router.get("/stats")
    async def get_stats(
        since_timestamp: Optional[float] = None,
        until_timestamp: Optional[float] = None,
        pole_id: Optional[int] = None
    ):
        """Returns aggregated telemetry stats (min, max, avg) for pole impact analysis."""
        return await get_telemetry_stats(
            since_timestamp=since_timestamp,
            until_timestamp=until_timestamp,
            pole_id=pole_id,
            stream=stream_selector.active,
        )

    @router.get("/export")
    async def export_telemetry_csv(
        pole_id: Optional[int] = None,
        since_timestamp: Optional[float] = None,
        until_timestamp: Optional[float] = None,
        is_upright: Optional[bool] = None,
        q: Optional[str] = Query(None, max_length=100),
        sort_by: str = "timestamp",
        sort_dir: Literal["asc", "desc"] = "desc",
        start: Optional[datetime.datetime] = None,
        end: Optional[datetime.datetime] = None,
        limit: Optional[int] = Query(None, ge=1, description="Leave out for every matching row"),
    ):
        """Streams every matching row as CSV, with the same filters as the history."""
        filters = dict(
            pole_id=pole_id,
            since_timestamp=_later(since_timestamp, epoch(start)),
            until_timestamp=_earlier(until_timestamp, epoch(end)),
            is_upright=is_upright,
            stream=stream_selector.active,
            q=q,
            sort_by=sort_by,
            sort_dir=sort_dir,
            limit=limit,
        )
        rows = iter_telemetry_history(**filters)
        try:
            # Starts the query now, so a bad sort column is a 400 and not a broken download
            first = await anext(rows, None)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

        async def body():
            try:
                yield ",".join(CSV_COLUMNS) + "\n"
                if first is None:
                    return
                yield _csv_line(first)
                async for row in rows:
                    yield _csv_line(row)
            finally:
                # A download cancelled half-way must hand its connection back to the pool
                await rows.aclose()

        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        return StreamingResponse(
            body(),
            media_type="text/csv",
            headers={"Content-Disposition": f"attachment; filename=telemetry_export_{stamp}.csv"},
        )

    return router
