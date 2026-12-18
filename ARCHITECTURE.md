# Architecture Reference: NIRIKSHA Infrastructure Safety Network

NIRIKSHA is a locally hosted, distributed environmental and infrastructure hazard monitoring platform. This document serves as the high-level technical architecture reference, outlining the end-to-end telemetry pipeline: distributed wireless mesh sensor nodes, serial or MQTT ingestion, local algorithmic signal conditioning (Kalman filtering, EWMA/CUSUM & IsolationForest anomaly detection, hazard fusion), asynchronous database persistence, and real-time dashboard rendering.

Any number of nodes is supported. They are grouped into mesh networks, each with one gateway, and laid out by the operator on the full-window Site Setup screen, opened from Settings. A water warning limit set for a node wins over the limit set for all nodes; with neither, 15 cm applies. Devices can be added at any time without renumbering existing ones. A node's radio range is capped at 170 m; the map draws likely hop-by-hop routes to the gateway from the placed positions (not reported by the mesh) and lists nodes with no route.

---

## 1. System Topology & Layered Pipeline

```mermaid
%%{init: {
  "theme": "base",
  "themeVariables": {
    "fontFamily": "Inter, Segoe UI, -apple-system, BlinkMacSystemFont, Roboto, sans-serif",
    "fontSize": "13px",
    "primaryColor": "#ffffff",
    "primaryBorderColor": "#64748b",
    "primaryTextColor": "#0f172a",
    "lineColor": "#475569",
    "clusterBkg": "#f8fafc",
    "clusterBorder": "#94a3b8"
  },
  "flowchart": { "curve": "basis", "htmlLabels": true, "nodeSpacing": 25, "rankSpacing": 40 }
} }%%
flowchart TB
    subgraph EDGE["One mesh network (2.4 GHz), for each network on the site"]
        direction LR
        P1["<b>Relay node</b><br/>Voltage probe or PZEM-004T<br/>HC-SR04, tilt switch"]
        P2["<b>Relay node</b><br/>Any mix of the supported sensors"]
        P3["<b>Gateway node</b><br/>painlessMesh root, motion sensor<br/>USB serial (115200)"]
        P1 -.->|"painlessMesh RF"| P3
        P2 -.->|"painlessMesh RF"| P3
    end

    subgraph INGEST["Ingestion, one active stream (FastAPI)"]
        direction LR
        SER["<b>PySerial Ingestor</b><br/>One reader per gateway port"]
        MQ["<b>Async MQTT Ingestor</b><br/>aiomqtt client (TCP 1883)"]
        NORM["<b>Unified Normalizer</b><br/>Maps payload to Canonical schema<br/>Inactive to NOT_CONNECTED"]
        SER --> NORM
        MQ --> NORM
    end

    P3 ==>|"USB UART Cable (COMx)"| SER

    subgraph PIPELINE["Algorithmic Signal Processing Pipeline"]
        direction LR
        KAL["<b>1D Kalman Filter Bank</b><br/>Tuned Q/R noise rejection"]
        ANOM["<b>Streaming Anomaly Bank</b><br/>EWMA baseline, CUSUM drift"]
        FUS["<b>Hazard Fusion Engine</b><br/>Electrical, fire/gas, flood &amp; tilt hazards"]
        KAL --> ANOM --> FUS
    end

    NORM -->|"Normalized floats"| KAL

    subgraph FANOUT["Decoupled Fan-Out &amp; Client Distribution"]
        direction LR
        BUF[("<b>Memory Batch Buffer</b><br/>Flush @ 250-300ms or 50 items")]
        WS["<b>WebSocket Hub</b><br/>Thread-safe asyncio broadcaster"]
    end

    FUS -->|"Enriched record"| BUF
    FUS -->|"Real-time stream"| WS

    PG[("<b>PostgreSQL 14+</b><br/>asyncpg pool, executemany")]
    BUF ==>|"Multi-row batch transaction"| PG

    CLIENT["<b>React 19 + Vite Dashboard</b><br/>Sliding window (50-100 pts), rAF 60 FPS throttler, Web Audio siren"]
    WS ==>|"WebSocket /ws/telemetry"| CLIENT

    classDef default fill:#ffffff,stroke:#64748b,stroke-width:1px,color:#0f172a;
    classDef nodeSafe fill:#f0fdf4,stroke:#16a34a,stroke-width:1.5px,color:#14532d;
    classDef nodeIngest fill:#f8fafc,stroke:#475569,stroke-width:1.5px,color:#0f172a;
    classDef nodeAnalytics fill:#ede9fe,stroke:#7c3aed,stroke-width:1.5px,color:#4c1d95;
    classDef nodeHazard fill:#fef2f2,stroke:#ef4444,stroke-width:1.5px,color:#991b1b;
    classDef nodeClient fill:#eff6ff,stroke:#2563eb,stroke-width:1.5px,color:#1e3a5f;
    classDef nodeStorage fill:#f1f5f9,stroke:#334155,stroke-width:2px,color:#0f172a;

    class P1,P2,P3 nodeSafe;
    class SER,MQ,NORM nodeIngest;
    class KAL,ANOM nodeAnalytics;
    class FUS nodeHazard;
    class BUF,PG nodeStorage;
    class WS,CLIENT nodeClient;
```

---

## 2. Where things live

```
backend/
├── scripts/             Create the schema, wipe data
└── app/
    ├── main.py          Startup, shutdown and the ingest path
    ├── core/            Settings, hazard limits, the wire message, text cleanup
    ├── nodes/           Node and network registry, board to node matching
    ├── protocols/       Normalizer, serial readers, MQTT, stream choice
    ├── analytics/       Kalman, EWMA and CUSUM, Isolation Forest, tilt, hazard fusion
    ├── forecasting/     FloodCast water level model
    ├── db/              Pool, schema, batch buffer, readings, alerts, nodes, forecasts
    ├── ai/              Assistant tools, Bedrock client, rule based fallback
    └── routers/         REST and WebSocket endpoints

frontend/src/
├── components/          layout/, ui/ and one folder per feature: views, map, 3D pole view, assistant panel, settings
├── hooks/               Live readings, alerts, hazards and siren
├── state/               Site layout shared by every page
├── utils/               Wire message parsing, series and tilt helpers
└── constants/, theme/, types/
```

### Node identity

Each node has a permanent `uid`, stored with readings and alerts, and a `number` that the operator sees and can edit. A packet is matched to a node by the board's mesh ID. An unknown board is registered as unplaced and is analysed and alarmed like any other until it is assigned.

### Node addresses

`GET /api/nodes/addresses` reverse-geocodes placed nodes: through BigDataCloud's keyed API when `BIGDATACLOUD_API_KEY` is set (area level, no street), otherwise a Nominatim-compatible service (`GEOCODER_URL`, street level). Both empty turns it off. One request a second, cached by position and service in `node_addresses`. BigDataCloud's keyless endpoint must not be used: its terms forbid stored or server-side coordinates. Node coordinates leave the site for that lookup. The dashboard node list searches number, name and address.

### One message format

`app/core/wire.py` builds the message used by the WebSocket, the REST API and the CSV export, and `frontend/src/utils/wire.ts` reads it. Both test suites check against `shared/telemetry.example.json`, so the two cannot drift apart. A sensor a node does not carry has status `NOT_CONNECTED` and value `null`.

### Environmental and multi-hazard telemetry

The shared packet carries temperature, humidity, four gas channels, electrical metering, six-axis IMU readings, and derived pitch, roll, and tilt angle alongside the existing water, voltage, and tilt-switch fields. The tilt switch and IMU angle are independent: an angle breach can raise a structural alert, but never changes the switch reading. Node Setup controls which channels are fitted; absent values remain `NOT_CONNECTED`.

The fire/combustion index combines temperature with the combustible-gas and CO channels. Its critical alert limit is 75%, with a direct temperature emergency at 60°C; 45°C is the temperature warning limit. CO, air-quality, H2S, and humidity warnings use the NIRIKSHA limits (50 ppm, 150 ppm, 15 ppm, and 85%). Gas alarms assume calibrated ppm payloads; raw ADC counts must be calibrated before being sent under those fields. Firmware sketches are unchanged, so dashboard readings appear only when the selected stream supplies them.

### Streams

Serial and MQTT are the only streams, and exactly one is active. History, alerts and the assistant are filtered by stream, and filter and model state resets on a switch. `backend/tests/test_stream_isolation.py` enforces this.

### Assistant

The assistant reads through tools over the registry, repositories and status objects. Actions are only proposals: the dashboard shows a Confirm button that calls the ordinary alert and water limit endpoints.

---

## 3. Algorithmic Telemetry Processing Pipeline

```mermaid
%%{init: {
  "theme": "base",
  "themeVariables": {
    "fontFamily": "Inter, Segoe UI, -apple-system, BlinkMacSystemFont, Roboto, sans-serif",
    "fontSize": "13px",
    "primaryColor": "#ffffff",
    "primaryBorderColor": "#64748b",
    "primaryTextColor": "#0f172a",
    "lineColor": "#475569",
    "clusterBkg": "#f8fafc",
    "clusterBorder": "#94a3b8"
  },
  "flowchart": { "curve": "basis", "htmlLabels": true, "nodeSpacing": 25, "rankSpacing": 40 }
} }%%
flowchart TB
    RAW["<b>Raw Transducer Reading (zₖ)</b><br/>Voltage ADC, Ultrasonic echo, IMU kinematics"]

    subgraph KALMAN["Stage 1: 1D Discrete-Time Linear Kalman Filter"]
        direction TB
        K_OP["1. Predict: x̂ₖ|ₖ₋₁ = x̂ₖ₋₁|ₖ₋₁, Pₖ|ₖ₋₁ = Pₖ₋₁ + Q<br/>2. Gain: Kₖ = Pₖ|ₖ₋₁ / (Pₖ|ₖ₋₁ + R)<br/>3. Update: x̂ₖ|ₖ = x̂ₖ|ₖ₋₁ + Kₖ(zₖ - x̂ₖ|ₖ₋₁)<br/>4. Covariance: Pₖ|ₖ = (1 - Kₖ)Pₖ|ₖ₋₁"]
    end

    RAW -->|"Noisy ADC sample"| KALMAN

    subgraph ANOMALY["Stage 2: Streaming Anomaly &amp; Drift Engine"]
        direction TB
        A_OP["- EWMA Baseline: μₖ = μₖ₋₁ + α(xₖ - μₖ₋₁)<br/>- Surge Spike Test: |zₖ| = |xₖ - μₖ| / σₖ &gt; 3.0<br/>- Two-Sided CUSUM: Sₖ⁺ = max(0, Sₖ₋₁⁺ + eₖ - k)"]
    end

    KALMAN -->|"Noise-Suppressed x̂"| ANOMALY

    subgraph FUSION["Stage 3: Multi-Sensor Composite Hazard Fusion"]
        direction TB
        F_OP["- Electrocution Risk Index: min(100, V_score × Depth_factor)<br/>- Tilt Debounce: Multi-frame persistence check"]
    end

    ANOMALY -->|"Conditioned metric stream"| FUSION

    OUT[("<b>Enriched Telemetry Record &amp; Alert Event</b><br/>Enqueued in buffer &amp; broadcast via WebSocket")]
    FUSION ==> OUT

    classDef default fill:#ffffff,stroke:#64748b,stroke-width:1px,color:#0f172a;
    classDef nodeRaw fill:#f8fafc,stroke:#475569,stroke-width:1.5px,color:#0f172a;
    classDef nodeKalman fill:#ede9fe,stroke:#7c3aed,stroke-width:1.5px,color:#4c1d95;
    classDef nodeAnomaly fill:#eff6ff,stroke:#2563eb,stroke-width:1.5px,color:#1e3a5f;
    classDef nodeHazard fill:#fef2f2,stroke:#ef4444,stroke-width:1.5px,color:#991b1b;
    classDef nodeEnriched fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#14532d;

    class RAW nodeRaw;
    class K_OP nodeKalman;
    class A_OP nodeAnomaly;
    class F_OP nodeHazard;
    class OUT nodeEnriched;
```

### Mathematical Formulations & Tuning:
- **Ultrasonic Depth**: $Q = 0.05, R = 2.0$ (absorbs surface waves while tracking submersion depth).
- **Electrical Potential**: $Q = 0.1, R = 0.2$ (fast response to lethal voltage leakage).
- **Electrocution Risk Index ($0 - 100\%$)**: Fuses voltage potential with water depth ($S_{\text{volt}} \times \text{Multiplier}_{\text{depth}}$).
- **Structural Tilt Debounce**: Confirms sustained `is_upright = false` or IMU `tilt_angle >= 15°` across consecutive packets.

---

## 4. Ingestion and storage

1. **Serial readers:** one per network gateway port. They catch `SerialException` and reconnect after 2 seconds, so an unplugged cable never stops the server. Identical packets heard by two gateways are stored once.
2. **MQTT task:** an `aiomqtt` subscriber on the topic set in `MQTT_TOPIC`.
3. **Batch buffer:** readings queue in memory and are written with `executemany` every 250 to 300 ms, or at 50 records.
4. **WebSocket fan out:** every connected browser gets each message without waiting for the database.

## Sign-in

`AUTH_MODE=cognito` is the default: `app/auth/cognito.py`, `app/auth/session.py` and `app/routers/auth.py`. The Cognito user pool (stack `niriksha-accounts`, `python infra/scripts/deploy.py --accounts`) holds passwords and sends every code; there is no SMTP. The backend calls only the pool's unsigned app-client operations, so sign-in needs no AWS credentials. Registration takes a name, email, mobile number, password and birthdate; the emailed code confirms the account, then a texted code verifies the number and may be skipped. An unverified number cannot be turned on for calls. The number is mirrored into `app_user` encrypted, so registering needs `KMS_KEY_ID` or `LOCAL_DATA_KEY`. The session is our own signed cookie and a password reset revokes older ones. `/login` takes an optional `remember` (default true): when false the cookie has no `Max-Age`, so it ends with the browser, while the token inside still expires after `SESSION_TTL_SEC`.

The screens live in `frontend/src/components/auth/`. `AuthShell` pairs a drawing-sheet panel (`MeshSchematic`, an illustration with no readings) with the form; its `data-scene` (`signin`, `register`, `recover`, `granted`, `idle`) drives the drawing from `auth.css`, and every movement there stops under `prefers-reduced-motion`. `login` and `resetPassword` return the user and the screen calls `enterSession` after a short hand-off. Password strength (`passwordStrength.ts`) is advice only; the server's 8 character minimum is the only rule. Registration is open and every account is an admin. `alb` keeps the load-balanced Cognito path, and `off` is for development and tests. Alert calls cannot use Amazon Connect from this AWS account (AISPL accounts cannot create instances), and End User Messaging has no voice to India, so without another provider calls are logged only.

### Deployed architecture

Minimum cost: one Lightsail `micro_3_1` server (1 GB plus 2 GB swap) runs Docker Compose with PostgreSQL, the backend and Caddy, which serves `frontend/dist`, proxies `/api` and `/ws`, and gets its own HTTPS certificate for `{$DOMAIN_NAME}` (an sslip.io name). Cognito (`niriksha-accounts` stack) holds accounts with open sign-up, IoT Core carries gateway telemetry over MQTT, and Bedrock powers the assistant. Deploy with `python infra/scripts/deploy.py`; there is no VPC, load balancer, Kinesis or Aurora.

## 5. GitHub Pages Simulated Deployment

For public, backend-free demos, `.github/workflows/deploy-gh-pages.yml` builds the frontend with `VITE_SIMULATION_MODE=true` and publishes `frontend/dist` to the `gh-pages` branch whenever code changes land on `main` (ignoring `docs/**`, `**/*.md`, `LICENSE`, and `.gitignore`). In simulation mode, `frontend/src/simulation/simEngine.ts` intercepts API calls and emits in-browser telemetry controlled by `SimulationBanner.tsx` (branch indicator, scenario selector, and Start/Pause/Reset controls).

## Dashboard look

Light only. Colour means action (cobalt) or pole state (red, amber, green). Titles, pole numbers and readings use bundled Barlow Semi Condensed, text uses Inter. The pole line (`frontend/src/components/dashboard/overview/PoleLine.tsx`) leans a pole only from the measured tilt angle, never from the tilt switch.

---

## 6. Horizontal Scaling, Redis & Load Balancing

1. **PostgreSQL State Persistence (`app_settings`, `nodes`, `networks`, `user_session`)**: Site layout, user sessions, and runtime settings (`stream_source`, `mqtt`) are persisted in PostgreSQL (`backend/app/db/settings_repo.py`, `nodes_repo.py`, `auth/session.py`) so restarts never reset operator configuration.
2. **Redis (`backend/app/cache/redis_client.py`)**: Provides distributed API rate limiting (`INCR`/`EXPIRE` fixed-window middleware), short-lived response caching, and WebSocket Pub/Sub fan-out (`niriksha:ws_broadcast`) so telemetry broadcast on one backend replica reaches clients connected to any other replica. When Redis is unavailable in local development, the backend falls back cleanly to in-memory rate limiting and local WebSocket broadcast.
3. **Nginx Load Balancing (`docker-compose.yml`, `nginx/nginx.conf`)**: Runs multiple FastAPI backend replicas behind an Nginx `least_conn` upstream with Docker DNS service discovery, automatic `proxy_next_upstream` failover, and WebSocket upgrade proxying.
