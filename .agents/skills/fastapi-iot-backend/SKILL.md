---
name: fastapi-iot-backend
description: >-
  Expert guidelines and best practices for developing, operating, and extending
  the FastAPI backend for IoT telemetry, WebSockets, PySerial/MQTT ingestion,
  ML scoring, and high-throughput PostgreSQL/asyncpg buffering.
---

# FastAPI IoT Telemetry Backend Skill

Architecture guidelines and operational patterns for the NIRIKSHA FastAPI backend layer.

## Core Architecture & Patterns

1. **Application Lifecycle (`lifespan` in `backend/app/main.py`):**
   - Startup: initializes `asyncpg` pool (`init_db()`), starts `batch_flush_worker()`, `serial_mgr.run_loop()`, and `mqtt_mgr.run_loop()`.
   - Shutdown: calls `serial_mgr.stop()`, `mqtt_mgr.stop()`, cancels background tasks, and closes the DB pool (`close_db()`).

2. **High-Throughput PostgreSQL & `asyncpg` Ingestion (`backend/app/db/`):**
   - Telemetry is never inserted row-by-row synchronously; packets enter `_batch_buffer` via `buffer_insert_telemetry()` and flush via `executemany` every `BATCH_FLUSH_INTERVAL_MS` (default 300ms) or `BATCH_BUFFER_MAX_SIZE` (default 50).
   - Graceful degradation: if PostgreSQL is unreachable at startup, `get_pool()` returns `None` and real-time WebSocket streaming + in-memory processing continue running.

3. **Physical Protocol Ingestion (`backend/app/protocols/`):**
   - `SerialManager`: non-blocking executor reads over PySerial (`115200` baud), strips `MESH_JSON:`, auto-reconnects every 2s on `SerialException` / `OSError`.
   - `MqttManager`: `aiomqtt` async subscriber on `niriksha/poles/+/telemetry` and `telemetry/#`, exponential reconnect backoff, non-destructive `trigger_reconnect()` on config updates (`POST /api/mqtt/config`), and alert publishing (`QoS 1`).
   - Zero mock generators in production runtimes.

4. **Pipeline Order (`ingest_packet` in `backend/app/main.py`):**
   - Only the active stream is accepted; duplicates are dropped and the node is resolved through `node_registry`.
   - `normalize_mesh_packet()` -> `PoleKalmanBank` (synchronized back to `packet["sensors"]`) -> `AnomalyDetectorBank` (EWMA + CUSUM) & `PoleIsolationForestBank` (`scikit-learn` `IsolationForest`) -> `MultiSensorFusionEngine` -> `record_alert_if_new()` -> `buffer_insert_telemetry()` & `ws_manager.broadcast()`.

## Common Development Commands

```powershell
Push-Location backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
ruff check .
python -m pytest --cov
Pop-Location
```
