# NIRIKSHA Backend

FastAPI service that reads sensor nodes over serial or MQTT, checks for hazards, stores readings in PostgreSQL and sends them live to the dashboard.

## Layout

```
backend/
├── scripts/                init_postgres.py (creates the schema), clean_db.py (wipes data)
├── app/
│   ├── main.py             Startup, shutdown, ingest path, health check
│   ├── core/               config (.env), hazards (limits), wire (message format), text
│   ├── nodes/              registry of nodes and networks, board to node matching
│   ├── protocols/          normalizer, serial_manager, serial_pool, mqtt_manager, stream_source
│   ├── analytics/          kalman, anomaly, isolation_forest, tilt_kinematics, fusion_engine
│   ├── forecasting/        FloodCast training and inference, see its README
│   ├── db/                 connection, schema, buffer, and one repository per table group
│   ├── ai/                 tools, Bedrock client, diagnostics (rule based fallback)
│   ├── routers/            nodes, telemetry, alerts, forecast, stream, ports, mqtt, assistant, websockets
│   └── prompts/            assistant system prompt
└── tests/
    ├── support/            fake boards and site layouts used only by tests
    └── e2e_server.py       server with fake boards for the browser tests
```

## Data path

1. A packet arrives from a serial gateway or the MQTT broker. Only the active stream is accepted.
2. The registry matches the board to a node. Unknown boards are registered as unplaced.
3. The normalizer maps it to the common sensor set. A sensor the node does not carry is `NOT_CONNECTED` with value `null`. A non zero reading is always kept, so a wrong sensor setting can never hide a voltage hazard.
4. Kalman filtering, anomaly detection and hazard fusion run.
5. The reading is queued for a batch write and sent to connected dashboards.

## Run

```powershell
..\scripts\setup-backend.ps1
..\scripts\start-backend.ps1
```

The start script uses `uvicorn app.main:app`. On Windows it selects the selector event loop, which the MQTT client needs.

## Settings

Copy `.env.example` to `.env`.

| Keys | Purpose |
| :--- | :--- |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | PostgreSQL connection |
| `DB_MIN_POOL_SIZE`, `DB_MAX_POOL_SIZE` | Connection pool |
| `BATCH_FLUSH_INTERVAL_MS`, `BATCH_BUFFER_MAX_SIZE` | Batch writes |
| `SERVER_HOST`, `SERVER_PORT` | HTTP server |
| `STREAM_SOURCE` | Stream used until one is chosen in Settings, `serial` or `mqtt` |
| `SERIAL_PORT`, `SERIAL_BAUD` | Gateway port. Blank port means auto detect |
| `MQTT_ENABLED`, `MQTT_BROKER_HOST`, `MQTT_BROKER_PORT`, `MQTT_TOPIC`, `MQTT_USERNAME`, `MQTT_PASSWORD`, `MQTT_CLIENT_ID` | Broker |
| `BEDROCK_MODEL_ID`, `BEDROCK_GUARDRAIL_ID`, `BEDROCK_GUARDRAIL_VERSION` | Assistant model and its guardrail |
| `SAVE_AI_MARKDOWN`, `AI_MARKDOWN_DIR` | Assistant logs |

## Tests

```powershell
pip install -r requirements-dev.txt
ruff check .
python -m pytest --cov
```

The database tests need PostgreSQL and use a separate `niriksha_test` database. Your data is not touched.
