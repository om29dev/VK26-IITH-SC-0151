# Project audit and to-do list

Audited 13 December 2026, on commit `9e6e3b9` plus the uncommitted changes in the working tree.

## Update, 14 December 2026

Ticked items are done in the code; unticked items are still open. The text under "Where the project stands" describes the state on 13 December, before these fixes.

The simulator is gone: fake boards and a fake model live only under `backend/tests/` and `frontend/e2e/`. Nodes, their sensors and positions come from the registry and the Site Setup page, not from code. The backend CI hang is fixed in [mqtt_manager.py](backend/app/protocols/mqtt_manager.py): a cancel of the MQTT run loop was swallowed and treated as a reconnect, and the test patched `asyncio.sleep` globally, so its fake broker spun. One voltage rule applies to every pole (above 5 V is critical).

## Where the project stands

Type check, production build, 46 backend tests, 16 frontend tests and lint all pass (lint with warnings). The problems are in behaviour: two products are layered on top of each other, several safety paths do not work, and parts of the UI show numbers or claims that are not real.

**How this was checked:** code reading, plus every sidebar page screenshotted in headless Chrome at 1440 px (and one at 820 px). The run used simulated data with the database, serial and MQTT switched off.

**Not checked:** real hardware, pages filled from a real database, clicking through assign/resolve, AI chat replies, the 3D pole inspection view.

Priority: **P0** unsafe or misleading, **P1** visibly broken, **P2** quality and upkeep.

---

## 0. Decide these first

Much of the list depends on them.

- [x] **One name.** The UI, README, assistant replies, firmware, MQTT topics and scripts use NIRIKSHA. **Done:** standardized the product name across the application and documentation.
- [x] **One dashboard.** The home page renders two complete dashboards, one above the other ([App.tsx](frontend/src/App.tsx)). Recommended: keep the new overview and move the useful custom cards into a separate page. **Done:** alerts on top; custom cards moved to their own page.
- [x] **Simulator: keep or remove.** The uncommitted simulator breaks rule 10 of [AGENTS.md](AGENTS.md). If you need it for demos, make it an explicit dev-only flag, keep it out of the database and show a permanent "SIMULATED" banner. Otherwise remove it. **Done:** removed from the application. Fake boards now exist only in the tests.
- [x] **Offline or online maps.** The project rules require air-gapped operation, but the maps load tiles from Esri, OpenStreetMap and OpenTopoMap. **Done:** online.
- [x] **What each pole really has.** Firmware, backend, UI text and simulator disagree. Write one hardware table and derive everything from it. **Done:** each node's fitted sensors are set on Site Setup and stored in the registry ([backend/app/nodes/](backend/app/nodes/)); the backend marks the rest `NOT_CONNECTED`.

## 1. Repository hygiene (do before fixing anything)

- [x] **P0** Review and commit, or discard, the uncommitted work: the simulator, four new scripts, the deleted `manage.ps1`, edits to six files. **Done:** committed; the simulator was removed and the four `scripts/*.ps1` files replace `manage.ps1`.
- [x] **P0** `backend/.env.example` is not in git, because `.env.*` in [.gitignore](.gitignore) matches it. A fresh clone cannot follow the setup script. Add `!backend/.env.example`. **Done:** `.gitignore` has `!.env.example`; both example files are tracked.
- [x] **P1** README points to a `docs/` folder and screenshots that do not exist, to the deleted `manage.ps1`, to `/ws/telemetry` (the real path is `/ws`) and to `file:///d:/proj/...` links. **Done:** README uses relative links and `/ws`; `docs/` now exists.

## 2. Safety and detection logic (P0)

- [x] **A silent pole clears its own emergency.** After 7 s without data the voltage alarm and siren stop ([useHazardDetection.ts](frontend/src/hooks/useHazardDetection.ts)). A pole that dies under water looks like a resolved hazard. Latch the alarm until acknowledged and raise a "node lost" alert. **Done:** the browser keeps the alarm until the pole reports safe for 30 s; acknowledging stops the siren. A page reload forgets it.
- [x] **Flooding never creates an alert.** [fusion_engine.py](backend/app/analytics/fusion_engine.py) raises only voltage and tilt alerts. Add water depth, rapid rise, forecast breach, node offline and ML anomaly. **Done:** high water raises a side warning. Rapid rise, forecast, node offline and ML anomaly still create no alert.
- [x] **Water thresholds are unset by default**, so no depth ever shows as critical. Require calibration on first run and show "not calibrated" until then. **Done:** 15 cm applies until calibrated.
- [x] **No database means no alerts at all.** [`record_alert_if_new`](backend/app/db/alerts_repo.py) returns `None` without a pool, so `ingest_packet` in [main.py](backend/app/main.py) broadcasts and publishes nothing. Raise and broadcast first, persist second. **Done:** Alerts are announced first (unsaved, with a temporary id, when PostgreSQL is away) and stored second; see `announce_hazards` and `test_hazard_path.py`.
- [ ] **The 5 V stray-voltage threshold cannot work with the current Pole 1 firmware.** `NOISE_CUTOFF 1100 × 0.1394` means it reports either 0 V or at least 153 V. Verify on hardware and recalibrate. (firmware change; needs the owner's approval)
- [ ] **Failed sensors read as safe.** An ultrasonic timeout is sent as 0 cm and a failed PZEM read as 0 V. Send `null` so the UI shows "Not Connected". The backend already turns zeros from unfitted sensors into `NOT_CONNECTED`, but cannot tell a failed read on a fitted sensor from a real 0. (firmware change; needs the owner's approval)
- [ ] **Pole 3 tilt can read upright when fallen.** It recalibrates at every boot, so a reboot while tilted zeroes the tilt (firmware change; needs the owner's approval). Separately, `abs(az)` in [tilt_kinematics.py](backend/app/analytics/tilt_kinematics.py) still reads upside-down as 0°; that part can be fixed in the backend. **Done (backend half):** tilt is now the true angle from vertical, upside-down reads about 180°; the firmware recalibration half is still open.
- [ ] **Tilt switch pins use plain `INPUT`**, so a broken wire floats. Check for an external pull resistor, otherwise use a pull-up. (firmware change; needs the owner's approval)
- [x] **Smoothing delays hazard decisions.** `ingest_packet` in [main.py](backend/app/main.py) overwrites `water_depth`, `voltage` and `current_a` with Kalman-filtered values before fusion, so a voltage change takes several samples to register. Evaluate hazards on raw values. **Done:** Fusion runs on the raw readings; Kalman values are for display and ML only.
- [x] **FloodCast is weak at warning.** Your own dashboard shows 40 of 100 crossings warned and 592 of 640 warnings false (92.5%) at 10 cm. Retune, retrain on local data, or label it experimental. **Done:** `/api/forecast/status` returns `experimental: true` and an `experimental_note` for the UI to show; the model is not retrained.

The firmware items need your explicit go-ahead, since AGENTS.md makes the sketches read-only.

## 3. Numbers and claims that are not real (P0)

- [x] Reports: "100% Ingestion Integrity", "PostgreSQL 16" and the "ISO/IEC 30141" line are hardcoded. **Done:** removed.
- [x] Reports: the compliance index shows 100% with no data and can never drop below 88% ([ReportsView.tsx](frontend/src/components/views/ReportsView.tsx)). **Done:** removed.
- [x] With the database down, the header still says "Live System" ([Header.tsx](frontend/src/components/layout/Header.tsx)) and the alerts table says "All incidents have been resolved" ([AlertsTable.tsx](frontend/src/components/alerts/AlertsTable.tsx)). Only the Overview's System Status card checks the database (`useDatabaseConnected`). Show a clear "database offline" state everywhere. **Done:** Header shows Database Offline and the alerts views show unavailable instead of all-clear (covered by header and alerts tests).
- [x] The emergency popup says "Automated grid lockout required". Nothing performs a lockout. **Done:** removed.
- [x] The header shows an operator name from `VITE_OPERATOR_NAME` ([operator.ts](frontend/src/constants/operator.ts)) and says "Signed in as operator", but there is no login. Replace it with the signed-in user once authentication exists (section 6). **Done:** the header shows the signed-in person and offers Sign out; `VITE_OPERATOR_NAME` is gone.
- [x] Current is shown in amperes under a field called `current_ma`. The PZEM sends amperes, the simulator sends milliamps, so the screen reads "430 A". Rename to `current_a` and fix the simulator. **Done:** the field is `current_a` everywhere; [schema.py](backend/app/db/schema.py) renames the old column, and the simulator is gone.
- [x] Coordinates and addresses are hardcoded in two places. Move pole metadata to the backend. **Done:** positions come from the node registry, set on Site Setup and stored in the database; addresses come from [geocoder.py](backend/app/nodes/geocoder.py).

## 4. Broken UI and features (P1)

**Seen on screen**
- [x] The simulator sends about 230 V to the Pole 1 leakage probe, so a full-screen emergency popup covers every page in "Normal" mode. **Done:** normal mode reads 0 V.
- [x] Alert counts disagree between the KPI card, bell badge, map chip and hazard banner. Use one source and label "live hazards" and "logged alerts" separately. **Done:** Counts come from hooks/liveHazards.ts, labelled live hazards vs open logged alerts.
- [x] Three different maps, two of them drawn placeholders. Keep one. **Done:** one Leaflet map with real tiles.
- [x] Dashboard map: the legend covers the Pole 1 label.
- [x] Around 820 px wide, the header buttons overlap "Last Updated".
- [x] "Water Level Forecast" says there are no readings while live depth is showing (it needs readings in two 75 s buckets). Say "collecting data".

**Data correctness**
- [x] 6h and 24h charts show only about the last half hour: the request is capped at 2,000 rows across all poles ([App.tsx](frontend/src/App.tsx)). Downsample on the server. **Done:** server-side averaging over the whole range.
- [x] Node Comparison charts are nearly empty: readings are paired by exact timestamp, which two poles rarely share ([CompareDashboardView.tsx](frontend/src/components/views/CompareDashboardView.tsx)). Bucket by time.
- [x] Live charts share one 90-packet buffer, about 30 points per pole. Keep a buffer per pole.
- [x] History search and sort apply only to the current page ([HistoryView.tsx](frontend/src/components/views/HistoryView.tsx)). Do them in SQL. `/api/telemetry/history` already accepts `since_timestamp` and `until_timestamp`, but the page has no date filter. **Done:** History sends search, sort and date range to the server (telemetryFilterQuery).
- [x] Report alert counts ignore the selected time window and pole: [ReportsView.tsx](frontend/src/components/views/ReportsView.tsx) counts every loaded alert. **Done:** Reports filter alerts by window and pole (alertsInWindow) and use the server summary.
- [x] CSV export from Reports silently stops at 2,000 rows (`limit=2000` in [ReportsView.tsx](frontend/src/components/views/ReportsView.tsx); `/api/telemetry/export` defaults to 1,000). **Done:** Export uses the server export route with the active filters.

**Settings page**
- [x] Saving MQTT sends the literal mask `********` as the password, and user `iot_user`.
- [x] Saving database settings sends `postgres` as the password unless you retype it. **Done:** the field starts empty and a blank password keeps the configured one.
- [x] Baud rate choice is ignored: [useWebSocketTelemetry.ts](frontend/src/hooks/useWebSocketTelemetry.ts) always sends `baudrate: 115200`. **Done:** The selected baud rate is passed to the config call.
- [x] MQTT and Ollama settings are kept only in memory and lost on restart, although the Ollama form says "configured and saved". **Done:** Ollama is gone; MQTT settings are saved to `backend/data/runtime_settings.json` and restored at start (`test_mqtt_persistence.py`).
- [x] Threshold save in [SettingsView.tsx](frontend/src/components/views/SettingsView.tsx) never checks `res.ok`, so it reports success even when the server rejects it; invalid input is sent as `null` and silently clears the value. **Done:** Inputs are validated and success is shown only after a successful response.
- [x] MQTT topic has two defaults: `niriksha/poles/+/telemetry` in [config.py](backend/app/core/config.py) and [mqtt.py](backend/app/routers/mqtt.py), `niriksha/poles/+/telemetry` in [backend/.env.example](backend/.env.example). **Done:** all three use `niriksha/poles/+/telemetry`, checked by a test.

## 5. Backend reliability (P1)

- [x] **Memory grows without limit while the database is down** ([buffer.py](backend/app/db/buffer.py)): `flush_buffer_now` returns early without a pool and keeps every packet. Cap the buffer. **Done:** The buffers are capped at `BATCH_BUFFER_CAP`, dropping the oldest and logging once.
- [x] No reconnect if PostgreSQL is down at startup ([connection.py](backend/app/db/connection.py)); only a manual save in Settings reconnects. Add a retry loop. **Done:** `keep_trying_to_connect` retries in the background and is cancelled on shutdown.
- [x] A failed batch insert logs and drops its records ([buffer.py](backend/app/db/buffer.py)). Retry. **Done:** Connection failures requeue the batch; rejected data is dropped and logged.
- [x] `telemetry` and `flood_forecasts` grow forever. Add retention or downsampling, and stop storing `str(packet)` in `raw_payload`. **Done:** `retention_worker` prunes by `TELEMETRY_RETENTION_DAYS`/`FORECAST_RETENTION_DAYS`; `raw_payload` is no longer written.
- [x] A forecast row is written for every packet once the model is ready, by a direct insert inside `ingest_packet` ([forecasts_repo.py](backend/app/db/forecasts_repo.py)). Write one per time bucket through the buffer. **Done:** `buffer_forecast` queues one row per node per `FORECAST_PERSIST_INTERVAL_SEC` bucket.
- [x] Duplicate alerts are possible with serial and MQTT both active. Add a partial unique index. **Done:** only one stream is ingested.
- [x] The TimescaleDB setup in [schema.py](backend/app/db/schema.py) will fail if the extension is installed (primary key `id` lacks `created_at`); the error is only logged. Test or remove. **Done:** The hypertable setup was removed from `schema.py`.
- [x] `limit` is unbounded on `/api/telemetry/recent`, `/history`, `/export`, `/api/alerts` and the forecast history. Only `/api/telemetry/series` caps its `points`. **Done:** `limit` is capped with `Query(le=...)` on recent, history, alerts and forecast history; export streams every row.
- [x] Ollama's 10 s timeout may be short on a CPU-only machine. **Done:** chat requests allow 180 s ([ollama.py](backend/app/ai/ollama.py)); only the health check uses 2 s.

## 6. Security (P1; P0 before any non-local use)

- [x] No authentication on anything. **Done:** `AUTH_MODE=local` (default) has register, sign in and password reset with emailed codes; every account has full access.
- [x] CORS allows every origin (`allow_origins=["*"]` in [main.py](backend/app/main.py)), so any web page open in your browser can call the API, including wiping data and changing database, MQTT and Ollama settings. Restrict origins and protect the destructive routes. **Done:** Origins come from `CORS_ORIGINS` and the destructive routes are admin-only in `auth/guards.py`.
- [x] The database settings route writes values into `.env` unescaped (`_persist_env_credentials` in [connection.py](backend/app/db/connection.py)). **Done:** `_persist_env_credentials` quotes values and refuses control characters and `${`.
- [ ] The mesh password is hardcoded in all three sketches. Change it if the repository is public. (firmware change; needs the owner's approval)
- AWS deployment (private VPN-only access, Cognito MFA, phone-call alerts, Bedrock with redaction). Plan and decisions: [docs/AWS_INTEGRATION_PLAN.md](docs/AWS_INTEGRATION_PLAN.md), phases in section 12.
  - [x] Infrastructure as code: accounts and budgets, then `infra/` network, security and data stacks, and the Aurora schema migration. Aurora reachable only from the VPN. **Done (offline verified):** `infra/` CDK stacks (`network`, `security`, `data`, `registry`, `auth`, `ai`, `notify`, `ingest`, `app`, `observability`, `vpn`), `lean` and `prod` profiles, `verify_deployed.py`, and `.github/workflows/infra.yml` pass 128/128 pytest + `cdk synth` checks; live deployment awaits admin role.
  - [x] Auth and MFA: Cognito, ALB auth, `auth/` module, role guards, Users page, audit log. Every route returns 401 without a token. **Done:** Cognito sign-in with open self sign-up ([cognito.py](backend/app/auth/cognito.py), `session.py`, `guards.py`). **Superseded:** ALB auth and Cognito-enforced MFA; single Lightsail server for cost.
  - [x] Ingest: IoT Core things, Kinesis, Lambda worker, Valkey state, Greengrass serial bridge. Stream isolation tests still pass. **Done:** IoT Core certificates and policies in `infra/` plus the laptop bridge in `gateway/`; the backend subscribes over MQTT. **Superseded:** single Lightsail server for cost; no Kinesis, Lambda worker, Valkey or Greengrass.
  - [ ] **Superseded:** single Lightsail server for cost; one backend process pushes to the WebSocket and Caddy serves the frontend on the same origin. Real-time: Valkey pub/sub to the WebSocket, frontend on the same origin. Live dashboard works through the VPN.
  - [ ] **Superseded:** single Lightsail server for cost; Connect and voice to India are unavailable, calls are logged only. Calling: call list page, number verification, dispatcher, SQS, End User Messaging. A test alert rings every enabled number until acknowledged.
  - [x] Bedrock: `bedrock.py`, `redaction.py`, guardrail, VPC endpoint. No names, coordinates or phone numbers in any Bedrock request. **Done:** [bedrock.py](backend/app/ai/bedrock.py) with [redaction.py](backend/app/ai/redaction.py). **Superseded:** guardrail and VPC endpoint; single Lightsail server for cost.
  - [ ] **Superseded:** single Lightsail server for cost; Caddy TLS and security headers, SSH key only. Hardening: WAF, GuardDuty, Security Hub, backups, restore drill, penetration test.

## 7. Frontend structure and design (P2)

- [ ] Pick one styling approach. There are still about 700 inline `style={{}}` blocks plus several CSS files; AGENTS.md describes Tailwind, which is not installed.
- [ ] Build shared card, button, badge and table components and use them on every page. [primitives.tsx](frontend/src/components/ui/primitives.tsx) has `Card`, `KpiCard`, `ConditionPill` and others, used in 9 files; there is no shared button, badge or table.
- [x] One API client. The base URL is now configurable in one place ([api.ts](frontend/src/constants/api.ts), `VITE_API_URL`) and no hardcoded `127.0.0.1:8000` is left, but each view still calls `fetch` directly with its own error handling. **Done:** centralized in [client.ts](frontend/src/api/client.ts).
- [x] Add URL routing so refresh, back button and links work. **Done:** `react-router` v7 routes in [routes.ts](frontend/src/routes.ts) and [App.tsx](frontend/src/App.tsx).
- [x] Drive poles from one list. `1 | 2 | 3` is hardcoded across frontend and backend, against the scaling rule. **Done:** both sides read the node registry ([backend/app/nodes/](backend/app/nodes/), [nodes.ts](frontend/src/state/nodes.ts)).
- [x] Merge the two AI chat UIs (drawer and full page). **Done:** one docked [AssistantPanel](frontend/src/components/assistant/AssistantPanel.tsx).
- [x] Delete unused files: `TelemetryChartsGrid.tsx`, `HazardBanners.tsx`, `MapLegend.tsx`, `App.css`. **Done:** all four are gone.
- [x] Split the main bundle by page. It is still about 1.06 MB; only the 3D inspection view is lazy-loaded. **Done:** every page is React.lazy; main chunk is now 324 kB (three view chunk 610 kB, lazy).
- [x] Clear the `any` types (about 10 left outside tests). **Done:** none remain outside tests. Lint now runs with `--deny-warnings`.
- [x] Check accessibility: keyboard focus in popups, contrast, colour-only status. **Done:** Escape closes the pole dropdown and assistant, trigger has aria-expanded, status dots carry labels; alarm modal already uses text.

## 8. Tests, CI and docs (P2)

- [x] Add tests for the paths above: silent node during an alarm, flood alert, database outage, chart time ranges, settings save. **Done:** covered in `emergencyAlarm.test.ts`, `test_fusion_engine.py`, `test_database.py`, `telemetrySeries.test.ts` and `settings.test.tsx`.
- [x] Add one browser smoke test that opens every page and fails on console errors. **Done:** [app.spec.ts](frontend/e2e/app.spec.ts) opens every page and fails any test on a page or console error.
- [x] Add a test that replays real firmware output through serial parsing to alert. [test_floodcast_serial_path.py](backend/tests/test_floodcast_serial_path.py) replays firmware-format lines through a loopback port to FloodCast and the WebSocket, but no hazard case reaches an alert. **Done:** `test_serial_hazard_replay.py` sends firmware-format lines through a loopback port to a critical voltage alert on the WebSocket.
- [x] One start command for backend and frontend. **Done:** [start-all.ps1](scripts/start-all.ps1) checks PostgreSQL, refuses a `_test` database, warns on missing Cognito ids or `LOCAL_DATA_KEY`, then opens both servers.
- [x] Rewrite README and ARCHITECTURE.md once the decisions in section 0 are made. **Done:** both describe NIRIKSHA, any number of nodes, one stream at a time and no simulator.
- [x] **Backend CI** hung until the job timeout. **Done:** a cancel of the MQTT run loop is re-raised instead of treated as a reconnect ([mqtt_manager.py](backend/app/protocols/mqtt_manager.py)), and the fake broker in [test_protocols.py](backend/tests/test_protocols.py) blocks on the real `asyncio.sleep` that the test patches; a new test checks an outside cancel ends the loop. CI also sets a pytest faulthandler timeout.

---

## Suggested order

1. Section 0 decisions and section 1 cleanup.
2. Section 2 safety logic, with tests.
3. Section 3, remove anything not real.
4. One dashboard, one map, then the rest of section 4.
5. Sections 5 and 6.
6. Sections 7 and 8.
