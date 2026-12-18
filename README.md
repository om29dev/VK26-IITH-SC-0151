# NIRIKSHA - Distributed IoT Environmental & Hazard Monitoring Network

ESP32 mesh telemetry | MQTT | Python FastAPI | React | PostgreSQL | Amazon Bedrock

NIRIKSHA is a locally hosted monitoring and early-warning platform for utility poles and other field assets. ESP32 nodes send readings through a mesh gateway; the backend accepts telemetry from one configured source at a time, serial or MQTT, and processes, stores, and streams it to the dashboard.

The application supports local operation. Map tiles require an internet connection, and optional AWS-backed sign-in, notifications, and assistant features require their respective cloud configuration.

## What it monitors

- **Water and electrical hazards:** water depth and voltage readings are evaluated together by the hazard-fusion pipeline.
- **Structural movement:** the tilt switch (`tilted`) and measured angle (`tilt_angle`) remain independent signals.
- **Electrical measurements:** voltage, current, power, energy, frequency, and power factor when those sensors are fitted.
- **Telemetry quality:** Kalman smoothing, streaming EWMA/CUSUM statistics, and per-node Isolation Forest anomaly scoring.
- **Node health and history:** configurable node inventory, sensor connectivity, alerts, telemetry history, reports, and CSV export.

Sensors not fitted to a node are represented as `NOT_CONNECTED`, rather than as zero-valued measurements. The firmware in `firmware/` is included for reference; configure any device credentials securely and never commit them.

## Dashboard

The React dashboard includes an overview, live map, fleet inventory, node comparison, alert workflow, telemetry history, reports, and settings. The assistant is optional and uses Amazon Bedrock when configured; without it, the application retains its deterministic safety responses.

The dashboard is served locally during development.

## Architecture

```mermaid
flowchart LR
    N["ESP32 sensor nodes"] --> G["Mesh gateway"]
    G -->|"Serial"| I["FastAPI ingestion"]
    M["MQTT broker"] --> I
    I --> P["Normalization, filtering, anomaly detection, hazard fusion"]
    P --> D[("PostgreSQL")]
    P --> W["REST API and WebSocket"]
    D --> W
    W --> U["React dashboard"]
    W --> A["Optional Bedrock assistant"]
```

Only the selected stream (serial or MQTT) is analysed, stored, alarmed, and displayed. See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the service and data-flow details.

## Requirements

- Python 3.10 or newer
- Node.js version declared in [`frontend/.nvmrc`](frontend/.nvmrc)
- PostgreSQL 14 or newer
- Redis is optional for local development and used for distributed rate limiting and WebSocket fan-out in multi-replica deployments

## Install and run

Clone the private repository, then run setup from its root on Windows:

```powershell
git clone https://github.com/om29dev/vishwakarma-awards.git
Set-Location vishwakarma-awards
.\scripts\setup-backend.ps1
.\scripts\setup-frontend.ps1
```

The backend setup creates its virtual environment, copies `backend/.env.example` to `backend/.env` when needed, and initializes the database. Review the generated environment file and supply local database credentials before starting services. Never publish `.env` files.

Start the application:

```powershell
.\scripts\start-all.ps1
```

Or run the backend and frontend separately:

```powershell
.\scripts\start-backend.ps1
.\scripts\start-frontend.ps1
```

| Service | Local address |
| :--- | :--- |
| Dashboard | http://localhost:5173 |
| REST API | http://127.0.0.1:8000 |
| Interactive API docs | http://127.0.0.1:8000/docs |
| Telemetry WebSocket | `ws://127.0.0.1:8000/ws` |

For optional Amazon Bedrock features, configure the AWS region, model, and guardrail values documented in `backend/.env.example`. For container deployment, see [`docker-compose.yml`](docker-compose.yml) and the deployment notes in [`docs/AWS_INTEGRATION_PLAN.md`](docs/AWS_INTEGRATION_PLAN.md).

## Verification

Backend checks (database-backed tests require PostgreSQL):

```powershell
Push-Location backend
ruff check .
python -m pytest --cov=app --cov=main --cov-fail-under=85
Pop-Location
```

Frontend checks:

```powershell
Push-Location frontend
npm run lint
npm run typecheck
npm run coverage
npm run build
Pop-Location
```

The CI workflow also runs browser tests and compiles the firmware sketches. See [`.github/workflows/ci.yml`](.github/workflows/ci.yml) for the current jobs.

## Project layout

```text
vishwakarma-awards/
├── backend/       FastAPI services, telemetry processing, persistence, and tests
├── frontend/      React + TypeScript dashboard and browser tests
├── firmware/      ESP32 mesh nodes and gateway sketches
├── gateway/       Gateway bridge
├── docs/          Architecture notes and screenshots
├── scripts/       Windows setup, startup, and deployment helpers
└── ARCHITECTURE.md
```

See the backend and frontend READMEs for subsystem-specific guidance. The project audit is tracked in [`PROJECT_AUDIT.md`](PROJECT_AUDIT.md).
