import sys
import asyncio
import logging
import time
from contextlib import asynccontextmanager
from typing import Dict, Any

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.cache import check_rate_limit, close_redis, init_redis, is_redis_connected, subscribe_ws_events
from app.core.config import settings
from app.db import (
    init_db,
    close_db,
    buffer_insert_telemetry,
    batch_flush_worker,
    store_alert,
    ensure_forecasts_table,
    buffer_forecast,
    keep_trying_to_connect,
    retention_worker,
    get_recent_telemetry,
)
from app.ai.tools import AssistantToolbox
from app.auth import enforce_route_policy
from app.routers.auth import create_auth_router
from app.notify import cancel_local_dispatch, enqueue_critical_alert
from app.core.wire import hazard_status, to_wire
from app.analytics.live_alerts import UnsavedAlertGate
from app.db.alerts_repo import NEW, UNAVAILABLE
from app.db.connection import get_db_config
from app.db.nodes_repo import load_layout, save_layout
from app.nodes import node_registry
from app.nodes.geocoder import AddressBook
from app.protocols import SerialManager, MqttManager
from app.protocols.normalizer import apply_capabilities
from app.protocols.serial_pool import SerialGatewayPool
from app.protocols.stream_source import stream_of, stream_selector
from app.analytics import (
    PoleKalmanBank,
    AnomalyDetectorBank,
    PoleIsolationForestBank,
    MultiSensorFusionEngine,
)
from app.forecasting.flood_predictor import FloodCastService
from app.connection_manager import ws_manager
from app.routers import (
    create_ports_router,
    create_mqtt_router,
    create_stream_router,
    create_telemetry_router,
    create_alerts_router,
    create_ws_router,
    create_ai_assistant_router,
    create_forecast_router,
    create_nodes_router,
    create_users_router,
    create_call_contacts_router,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("main")

kalman_bank = PoleKalmanBank()
anomaly_bank = AnomalyDetectorBank()
isolation_forest_bank = PoleIsolationForestBank()
fusion_engine = MultiSensorFusionEngine()
floodcast_service = FloodCastService()

unsaved_alerts = UnsavedAlertGate()

DUPLICATE_WINDOW_SEC = 1.0
# An alert waits at most this long for the database before it is broadcast unsaved
ALERT_STORE_TIMEOUT_SEC = 2.0
_RAW_KEYS = ("water_depth", "voltage", "temperature", "mq2", "mq7", "mq135", "mq136")
_recent_messages: Dict[Any, tuple] = {}


def _smooth_readings(node_uid: int, packet: Dict[str, Any]):
    """Kalman smoothing for the raw analog and ultrasonic readings."""
    for key in _RAW_KEYS:
        packet[key] = kalman_bank.filter_value(node_uid, key, packet.get(key))


def _is_duplicate(packet: Dict[str, Any]) -> bool:
    """Two gateways in radio range of the same board forward the same message twice."""
    if packet.get("packet_type") == "status":
        return False
    hardware_id = packet.get("mesh_node_id")
    if hardware_id is None:
        return False
    fingerprint = tuple(
        packet.get(k) for k in ("water_depth", "voltage", "is_upright", "distance", "battery_v")
    )
    now = time.monotonic()
    previous = _recent_messages.get(hardware_id)
    _recent_messages[hardware_id] = (now, fingerprint, packet.get("network"))
    return bool(
        previous
        and now - previous[0] < DUPLICATE_WINDOW_SEC
        and previous[1] == fingerprint
        and previous[2] != packet.get("network")
    )


async def publish_layout():
    """Persists the site layout and tells every dashboard it changed."""
    await save_layout(node_registry)
    # Without a database the change stays in memory; do not republish it on every packet
    node_registry.dirty = False
    serial_pool.sync(node_registry.networks())
    await ws_manager.broadcast({"type": "NODES_CHANGED", **node_registry.as_dict()})


async def announce_hazards(hazards, pole_id: int, stream: str):
    """
    Every hazard reaches the dashboards and the broker, with or without a database.
    A stored alert carries its id; without PostgreSQL it goes out unsaved, once
    per hazard, rather than not at all.
    """
    for h in hazards:
        try:
            outcome, alert = await asyncio.wait_for(store_alert(
                pole_id=h["pole_id"],
                alert_type=h["alert_type"],
                severity=h["severity"],
                title=h["title"],
                description=h["description"],
                trigger_value=h.get("trigger_value"),
                unit=h.get("unit", ""),
                source=stream,
            ), timeout=ALERT_STORE_TIMEOUT_SEC)
        except asyncio.TimeoutError:
            outcome, alert = UNAVAILABLE, None

        if outcome == UNAVAILABLE:
            alert = unsaved_alerts.admit(h, stream)
        else:
            unsaved_alerts.mark(h, stream)
            if outcome == NEW:
                alert = {**alert, "persisted": True}
        if alert:
            await ws_manager.broadcast({"type": "NEW_ALERT", "alert": alert})
            await mqtt_mgr.publish_alert(alert)
            if alert.get("persisted"):
                await enqueue_critical_alert(alert)
    unsaved_alerts.settle(pole_id, (h["alert_type"] for h in hazards), stream)


async def ingest_packet(packet: Dict[str, Any]):
    """Kalman, anomaly detection and hazard fusion, then storage and the dashboard."""
    # Only the selected stream reaches analytics, alerts, storage and the dashboard
    if not stream_selector.accepts(packet.get("source")):
        return

    try:
        if _is_duplicate(packet):
            return

        if packet.get("packet_type") == "status":
            gateway = node_registry.resolve_gateway(packet)
            if gateway is None:
                return
            if node_registry.dirty:
                await publish_layout()
            packet["pole_id"] = gateway.uid
            packet["anomaly_score"] = None
            packet["is_ml_anomaly"] = False
            packet["status"] = "NORMAL"
            await ws_manager.broadcast(to_wire(packet))
            return

        node = node_registry.resolve(packet)
        if node is None:
            return
        if node_registry.dirty:
            await publish_layout()

        pole_id = node.uid
        packet["pole_id"] = pole_id
        stream = stream_of(packet.get("source"))
        apply_capabilities(packet, node.sensors)

        # Gateways or nodes with zero sensors fitted report health only, never anomaly scores or alarms
        if not node.sensors:
            packet["anomaly_score"] = None
            packet["is_ml_anomaly"] = False
            packet["electrocution_risk_index"] = None
            packet["status"] = "NORMAL"
            await ws_manager.broadcast(to_wire(packet))
            return

        # 1. Signal smoothing. Hazards are judged on the raw readings: a filter
        # lags a sudden change by several samples.
        raw = {key: packet.get(key) for key in _RAW_KEYS}
        _smooth_readings(pole_id, packet)

        # 2. Streaming statistical anomaly evaluation (EWMA & CUSUM)
        v_diag = anomaly_bank.analyze_sensor(pole_id, "voltage", packet.get("voltage"))
        if v_diag["is_anomaly"]:
            packet["voltage_anomaly"] = v_diag

        # 3. Unsupervised multivariate anomaly scoring (scikit-learn IsolationForest)
        ml_diag = isolation_forest_bank.score_packet(pole_id, packet)
        packet["anomaly_score"] = ml_diag["anomaly_score"]
        packet["is_ml_anomaly"] = ml_diag["is_anomaly"]

        # 4. Multi-sensor hazard fusion (Electrocution Risk, Tilt debounce) - independent of FloodCast
        as_measured = {**packet, **raw}
        hazards = fusion_engine.evaluate_hazards(as_measured, floodcast_service.limit_for(pole_id))
        packet["electrocution_risk_index"] = as_measured.get("electrocution_risk_index")
        packet["fire_combustion_index"] = as_measured.get("fire_combustion_index")
        packet["status"] = hazard_status(as_measured)
        await announce_hazards(hazards, pole_id, stream)

        # 5. NIRIKSHA FloodCast 5/10/15-min predictive water-level inference (fault-isolated)
        try:
            fc_resp, fc_ws = floodcast_service.process_packet(packet)
            packet["flood_forecast"] = fc_ws.model_dump()
            if fc_resp.forecast_status == "MODEL_READY":
                buffer_forecast(fc_resp.model_dump(by_alias=True), timestamp=packet.get("timestamp"))
        except Exception as fc_err:
            logger.warning(f"FloodCast inference skipped (non-fatal): {fc_err}")
            packet["flood_forecast"] = {
                "status": "MODEL_UNAVAILABLE",
                "horizons": {"5": None, "10": None, "15": None},
            }

        # 6. Asynchronous database buffering and WebSocket broadcast
        await buffer_insert_telemetry(packet)
        await ws_manager.broadcast(to_wire(packet))

    except Exception as e:
        logger.error(f"Error processing telemetry packet: {e}")


serial_mgr = SerialManager(broadcast_callback=ingest_packet)
serial_pool = SerialGatewayPool(serial_mgr, ingest_packet)
mqtt_mgr = MqttManager(broadcast_callback=ingest_packet)


async def _hydrate_forecaster():
    """Refills the FloodCast lookback from the selected stream's stored history."""
    try:
        rows = await get_recent_telemetry(
            limit=10000, since_timestamp=time.time() - 3900, stream=stream_selector.active
        )
        if rows:
            floodcast_service.hydrate_from_recent_telemetry(rows)
    except Exception as exc:
        logger.warning(f"FloodCast history hydration skipped: {exc}")


async def on_stream_change(stream: str):
    """Filters and forecasters learn from their input, so none of it may carry across streams."""
    global kalman_bank, anomaly_bank, isolation_forest_bank, fusion_engine
    kalman_bank = PoleKalmanBank()
    anomaly_bank = AnomalyDetectorBank()
    isolation_forest_bank = PoleIsolationForestBank()
    fusion_engine = MultiSensorFusionEngine()
    unsaved_alerts.reset()
    floodcast_service.reset_history()
    await _hydrate_forecaster()
    logger.info(f"Telemetry stream switched to '{stream}'.")
    await ws_manager.broadcast({"type": "STREAM_CHANGED", "stream": stream})

flush_task: asyncio.Task = None
serial_task: asyncio.Task = None
mqtt_task: asyncio.Task = None
db_task: asyncio.Task = None
retention_task: asyncio.Task = None
redis_pubsub_task: asyncio.Task = None
backend_started_at: float = time.time()
address_book = AddressBook(settings.GEOCODER_URL, settings.BIGDATACLOUD_API_KEY)


async def _after_database_connected(publish: bool = True):
    """Schema extras, the stored layout, settings and forecast history, once PostgreSQL is reachable."""
    await ensure_forecasts_table()
    await stream_selector.load_from_db()
    await mqtt_mgr.restore_config_from_db()
    await serial_mgr.restore_config_from_db()
    await floodcast_service.restore_thresholds_from_db()
    await load_layout(node_registry)
    if publish:
        await publish_layout()
        await _hydrate_forecaster()


@asynccontextmanager
async def lifespan(app: FastAPI):
    global flush_task, serial_task, mqtt_task, db_task, retention_task, redis_pubsub_task, backend_started_at
    backend_started_at = time.time()
    mqtt_mgr.restore_config()
    serial_mgr.restore_config()
    logger.info("Initializing PostgreSQL pool and tables...")
    if await init_db():
        await _after_database_connected(publish=False)
    else:
        # Keep serving live data and retry in the background
        db_task = asyncio.create_task(keep_trying_to_connect(_after_database_connected))

    if await init_redis():
        redis_pubsub_task = asyncio.create_task(
            subscribe_ws_events(ws_manager.instance_id, ws_manager.broadcast_local)
        )

    logger.info("Loading NIRIKSHA FloodCast model once at startup...")
    floodcast_service.load_model()
    await _hydrate_forecaster()

    logger.info("Starting background flusher, serial ingestion, and MQTT client...")
    flush_task = asyncio.create_task(batch_flush_worker())
    serial_task = asyncio.create_task(serial_mgr.run_loop())
    mqtt_task = asyncio.create_task(mqtt_mgr.run_loop())
    retention_task = asyncio.create_task(retention_worker())
    serial_pool.sync(node_registry.networks())

    yield

    logger.info("Shutting down ingestion loops and flushing pending buffers...")
    serial_mgr.stop()
    reader_tasks = serial_pool.stop()
    mqtt_mgr.stop()
    background = [
        t for t in (flush_task, serial_task, mqtt_task, db_task, retention_task, redis_pubsub_task, *reader_tasks) if t
    ]
    for task in background:
        task.cancel()
    # Wait for them to end: a flush still running while close_db() flushes and closes
    # the pool leaves a socket read pending, and on Windows the loop never closes.
    await asyncio.gather(*background, return_exceptions=True)
    await cancel_local_dispatch()
    await address_book.close()
    await close_redis()
    await close_db()


# Every route goes through the role policy; AUTH_MODE=off makes the caller a local admin
app = FastAPI(title="NIRIKSHA Industrial IoT Platform", lifespan=lifespan, dependencies=[Depends(enforce_route_policy)])

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_origin_regex=settings.CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def rate_limit_middleware(request: Request, call_next):
    path = request.url.path
    if (
        not settings.RATE_LIMIT_ENABLED
        or path == "/api/health"
        or path.startswith("/ws/")
        or request.client is None
        or request.client.host == "testclient"
    ):
        return await call_next(request)
    allowed, remaining = await check_rate_limit(
        f"{request.client.host}:{path.split('/')[1] if '/' in path else 'root'}",
        settings.RATE_LIMIT_REQUESTS,
        settings.RATE_LIMIT_WINDOW_SEC,
    )
    if not allowed:
        return JSONResponse(status_code=429, content={"detail": "Rate limit exceeded. Try again shortly."})
    response = await call_next(request)
    response.headers["X-RateLimit-Remaining"] = str(remaining)
    return response

app.include_router(create_ports_router(serial_mgr))
app.include_router(create_mqtt_router(mqtt_mgr))
app.include_router(create_stream_router(on_stream_change))
app.include_router(create_telemetry_router(serial_mgr))
app.include_router(create_alerts_router())
app.include_router(create_ws_router(serial_mgr, mqtt_mgr, serial_pool))


def system_health() -> Dict[str, Any]:
    """What the assistant may know about the running system. No credentials."""
    return {
        "stream": stream_selector.active,
        "database_connected": get_db_config()["connected"],
        "redis_connected": is_redis_connected(),
        "serial": {"port": serial_mgr.port, "connected": serial_mgr.is_connected, "last_error": serial_mgr.last_error},
        "network_gateways": serial_pool.status(),
        "mqtt": {"connected": mqtt_mgr.is_connected, "broker": mqtt_mgr.host, "topic": mqtt_mgr.topic},
        "forecast_model_loaded": floodcast_service.model is not None,
        "uptime_seconds": round(time.time() - backend_started_at),
    }


app.include_router(create_ai_assistant_router(AssistantToolbox(node_registry, floodcast_service, system_health)))
app.include_router(create_forecast_router(floodcast_service))
app.include_router(create_nodes_router(node_registry, publish_layout, address_book))
app.include_router(create_users_router())
app.include_router(create_auth_router())
app.include_router(create_call_contacts_router())


@app.get("/api/health", tags=["system"])
async def get_health() -> Dict[str, Any]:
    """Liveness probe with backend process uptime and FloodCast model availability."""
    now = time.time()
    return {
        "status": "ok",
        "started_at": backend_started_at,
        "uptime_seconds": round(now - backend_started_at, 1),
        "forecast_model_loaded": floodcast_service.model is not None,
        "database_connected": get_db_config()["connected"],
        "redis_connected": is_redis_connected(),
        "instance_id": ws_manager.instance_id,
    }


if __name__ == "__main__":
    import uvicorn
    loop_mode = "asyncio:SelectorEventLoop" if sys.platform == "win32" else "auto"
    uvicorn.run("app.main:app", host=settings.SERVER_HOST, port=settings.SERVER_PORT, reload=False, loop=loop_mode)
