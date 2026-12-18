---
name: offline-iot-dashboard
description: >-
  Guide and reference for designing, building, and operating offline, laboratory-grade,
  light-themed IoT dashboards using FastAPI, WebSockets, PySerial, MQTT, PostgreSQL (asyncpg),
  React + Vite, and local ML anomaly detection.
---

# Offline Light-Themed IoT Dashboard Skill

Documents the end-to-end architecture and operational standards for running NIRIKSHA in air-gapped or local laboratory environments.

## Architecture & Principles

1. **PostgreSQL + `asyncpg` Ingestion (`backend/app/db/`):**
   - Credentials and batch tuning live in `backend/.env` (`python-dotenv`).
   - Decoupled in-memory `_batch_buffer` flushes via `executemany` every `300ms` or `50` records over a long-lived `asyncpg.Pool`.
2. **Physical Ingestion Only (`backend/app/protocols/`):**
   - Telemetry is ingested strictly via Physical Serial (`SerialManager` with 2s retry backoff) and Industrial MQTT (`MqttManager` via `aiomqtt`).
   - Synthetic mock simulators are prohibited in production runtimes.
3. **Client Performance & Air-Gapped Rendering (`frontend/`):**
   - Map tiles load from the internet; zero external CDNs for code, fonts or icons; fonts (`@fontsource/inter`) and icons (`lucide-react`) bundle statically.
   - Enforce a 50-100 point sliding window and `requestAnimationFrame` throttling in `useWebSocketTelemetry.ts`.
   - Maintain a clean laboratory light aesthetic (`#f8fafc` canvas, `#ffffff` cards, `#2563eb` cobalt accents).

## Verification Workflow

1. Start local services: see the `system-management-ops` skill.
2. Backend unit/API tests: `Push-Location backend; python -m pytest -v; Pop-Location`.
3. Frontend lint, unit tests, and build: `Push-Location frontend; npm run lint; npm run test; npm run build; Pop-Location`.
