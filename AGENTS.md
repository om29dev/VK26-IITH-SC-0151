# Offline Light-Themed IoT Dashboard Project Rules

## Core Operational Directives

1. **Self-Contained Assets (Online Map Tiles Allowed)**
   - The deployed site is online. Real map tiles (OpenStreetMap, Esri, OpenTopoMap) are loaded from the internet at runtime.
   - Everything else stays bundled: never reference external CDNs (Google Fonts, unpkg, cdnjs, cloudflare, etc.) in `index.html` or CSS.
   - All fonts MUST be imported through NPM `@fontsource/*` packages and bundled into static production CSS.
   - All icons MUST be bundled locally via `lucide-react`.

2. **Aesthetic & Theme Guidelines**
   - Strictly light-themed laboratory/industrial aesthetic.
   - Backgrounds: `bg-slate-50`, card containers: `bg-white border border-slate-200 shadow-sm`.
   - Typography: Clean slate hierarchy (`text-slate-900`, `text-slate-700`, `text-slate-500`).
   - Primary Accent: Corporate Cobalt Blue (`#2563eb` / Tailwind `blue-600`).
   - Chart Lines: High-contrast cobalt blue `#2563eb`, grid lines in soft slate `#e2e8f0`.

3. **Database & Environment Standards (PostgreSQL + asyncpg)**
   - All database credentials, host, port, and batch flushing tuning MUST be loaded from `.env` via `python-dotenv`.
   - Telemetry ingestion must enforce decoupled in-memory batch buffers flushed in multi-row transactions (`executemany`) every 250-300ms.
   - Manage database connectivity through a long-lived `asyncpg.Pool` created in the FastAPI lifecycle.

4. **Serial Communication & Fault Tolerance**
   - The PySerial background ingestion worker must handle `serial.SerialException` gracefully.
   - Never allow a disconnected or unseated USB cable to crash the FastAPI backend.
   - Provide an automatic reconnection retry loop with exponential or fixed backoff (1-2s).

5. **Client Performance & Memory Protection**
   - Real-time data arrays in React state must enforce a sliding window buffer (maximum 50 to 100 data points per series).
   - Use `requestAnimationFrame` to throttle canvas/SVG rendering from raw high-frequency WebSocket packet rates to eliminate canvas/SVG lag during continuous 24/7 uptime.

6. **Multi-Node Mesh Telemetry & Unified Sensor Schema**
   - Any number of nodes, in any number of mesh networks with one gateway each, laid out by the operator on the Site Setup page. Never assume three poles. A node's permanent `uid` keys its history; its `number` is editable.
   - Tilt has two independent readings: `tilted` (switch) and `tilt_angle` (degrees). Never derive one from the other.
   - Microcontroller `.ino` sketches in `firmware/` (`pole1_sensor_node/`, `pole2_sensor_node/`, `pole3_gateway_hub/`) are read-only and must never be altered directly by agents unless explicitly directed.
   - All nodes transmit into their network gateway and are parsed into a **unified sensor schema**.
   - Telemetry packets emitted over WebSockets and saved to PostgreSQL provide the aligned sensor suite (`water_depth`, `is_upright`, `voltage`, `current_a`, `power`, `energy`, `frequency`, `pf`, 6-axis IMU `accel_*`/`gyro_*`/`pitch`/`roll`/`tilt_angle`, plus ML `anomaly_score`/`is_ml_anomaly`).
   - If a pole does not physically carry or activate a specific sensor, its status in `sensors` MUST be explicitly set to `"NOT_CONNECTED"` and its numerical value to `null`/`None`.
   - The React frontend must visually display `"Not Connected"` for inactive sensors instead of displaying misleading `0` values.

7. **Skill Consultation & Adherence (Mandatory)**
   - Always check the available skills (`.agents/skills/` and registered skills) before planning, implementing, or modifying features.
   - If a task touches an area covered by a skill, inspect and consult the relevant `SKILL.md` before executing changes.

8. **Structured Modular Architecture**
   - Organize modules cleanly by responsibility (`core/`, `db/`, `protocols/`, `analytics/`, `ai/`, `routers/`, `components/dashboard/`, etc.) with clear, maintainable interfaces rather than arbitrary line-count caps.
   - Multi-node selectors must utilize scalable search dropdowns (`PoleSelectDropdown`) to support arbitrary fleet growth beyond 3 poles.

9. **Human-Grade Craftsmanship**
   - Code must look natural, intentional, and human-written by experienced systems engineers.
   - Avoid synthetic AI boilerplate comments and maintain defensive error handling, resource cleanups, edge-case guards, and strict type safety.

10. **Telemetry Streams (Serial, MQTT)**
   - Exactly one stream is active, chosen in Settings (`/api/stream`, default from `STREAM_SOURCE`, else serial).
   - Streams must never affect one another: only the active stream is analysed, stored, alarmed and displayed. History, alerts and AI context are filtered by stream, and filter/model state resets on a switch.
   - The application contains no simulator, mock data or sample values. Fake boards and fake models live only under `backend/tests/` and `frontend/e2e/` or `frontend/src/__tests__/`.
   - Site specific values (node layout, names, addresses, people) come from the database, `.env` files or user input, never from literals in the code.
   - `backend/tests/test_stream_isolation.py` enforces stream separation and runs in CI.

11. **Algorithmic & ML Telemetry Processing**
   - Ingested telemetry passes through:
     - **1D Kalman Filtering**: Adaptive noise rejection on raw analog and ultrasonic sensors (`water_depth`, `voltage`, `current_a`).
     - **Streaming Statistical Anomaly Detection**: Exponentially Weighted Moving Average (EWMA), streaming Z-score spike flagging, and Cumulative Sum (CUSUM) drift detection.
     - **scikit-learn Isolation Forest Anomaly Detection**: Multivariate unsupervised scoring across active electrical, water submersion, and tilt kinematics features.
     - **Hazard Severity**: One voltage rule for every pole (>5 V is critical, whichever module measured it). Voltage and tilt are critical and sound the siren until acknowledged; a silent pole never clears them. High water is a side warning only.
     - **Multi-Sensor Hazard Fusion**: Cross-sensor risk indexing (Electrocution Risk Index fusing voltage and water submersion, plus structural tilt debounce filtering) feeding the **Assign -> Track -> Resolve** alert workflow.

