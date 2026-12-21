# NIRIKSHA - Distributed IoT Environmental and Hazard Monitoring Network

![ESP32](https://img.shields.io/badge/ESP32-Mesh%20Telemetry-E7352C?logo=espressif&logoColor=white)
![MQTT](https://img.shields.io/badge/MQTT-Messaging-660066?logo=eclipse-mosquitto&logoColor=white)
![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Amazon Bedrock](https://img.shields.io/badge/Amazon%20Bedrock-232F3E?logo=amazonaws&logoColor=white)

NIRIKSHA is a locally hosted monitoring and early-warning platform for utility poles and other field assets. ESP32 nodes send sensor readings through a 2.4 GHz mesh to a gateway; the backend accepts telemetry from one configured stream at a time (serial or MQTT), applies filtering and hazard analysis, stores the data in PostgreSQL, and streams updates live to the dashboard.

The application is designed for local operation. Map tiles require an internet connection. Optional AWS-backed features such as Cognito sign-in, Bedrock assistant responses, and AWS-integrated deployment require their respective cloud configuration.

Live interactive demo: https://om29dev.github.io/VK26-IITH-SC-0151/ (browser simulation preview with six hazard scenarios; no backend required).

## Screenshots

Captured from the isolated browser walkthrough using test-only sensor boards.

| Dashboard | Fire SOS | Fleet |
| :--- | :--- | :--- |
| ![Dashboard](docs/screenshots/dashboard.png) | ![Fire SOS](docs/screenshots/fire-sos.png) | ![Fleet](docs/screenshots/fleet.png) |

Other views: [Site Setup](docs/screenshots/site-setup.png), [Live Map](docs/screenshots/map.png), [3D Inspection](docs/screenshots/inspection-3d.png), [Comparison](docs/screenshots/compare.png), [History](docs/screenshots/history.png), [Reports](docs/screenshots/reports.png), [Alerts](docs/screenshots/alerts.png), [Settings](docs/screenshots/settings.png), [Pole Down](docs/screenshots/pole-down.png).

## Contents

- [What it monitors](#what-it-monitors)
- [Dashboard](#dashboard)
- [Architecture](#architecture)
- [Technology stack](#technology-stack)
- [Requirements](#requirements)
- [Install and run](#install-and-run)
- [Configuration](#configuration)
- [API and WebSocket](#api-and-websocket)
- [Verification](#verification)
- [Deployment](#deployment)
- [Security](#security)
- [Project layout](#project-layout)
- [Documentation](#documentation)
- [Team](#team)
- [Contributing](#contributing)
- [License](#license)

## What it monitors

- **Water and electrical hazards:** water depth and voltage readings are evaluated together by the hazard-fusion pipeline. The Electrocution Risk Index combines voltage and water submersion.
- **Structural movement:** the tilt switch (`tilted`) and measured angle (`tilt_angle`) remain independent signals. An IMU angle breach can raise a structural alert without changing the switch reading.
- **Electrical measurements:** voltage, current, power, energy, frequency, and power factor when those sensors are fitted.
- **Environmental and combustion hazards:** temperature, humidity, combustible smoke/gas, carbon monoxide, air quality, and hydrogen-sulfide readings feed threshold alerts. Temperature and combustible-gas readings also feed the fire index.
- **Fire and gas response:** critical fire events use the acknowledged SOS dialog. Carbon monoxide raises a critical live hazard and alert, while environmental and other gas thresholds raise warnings.
- **Telemetry quality:** 1D Kalman smoothing, streaming EWMA/CUSUM statistics, and per-node Isolation Forest anomaly scoring.
- **Node health and history:** configurable node inventory, sensor connectivity, alerts, telemetry history, reports, and CSV export.

Sensors that a node does not carry are represented as `NOT_CONNECTED` with a `null` value instead of misleading zero readings. The backend preserves this distinction so absent sensors are not treated as real measurements by analysis or hazard logic. The firmware in `firmware/` is included for reference; configure device credentials securely and never commit them.

Gas thresholds assume calibrated readings in ppm and must not be applied directly to raw ADC counts. Until a device sends a field, that reading remains `Not Connected`.

## Dashboard

The React dashboard provides an overview, live map, fleet inventory, node comparison, alert workflow, telemetry history, reports, and settings. It includes:

- A sliding-window telemetry view with throttled rendering for continuous operation.
- Site Setup for laying out any number of nodes across one or more mesh networks.
- Leaflet maps with node placement, gateway routes, and a 3D pole inspection view.
- Live alerts, the fire SOS dialog, and a browser-generated siren using the Web Audio API.
- An optional assistant that uses Amazon Bedrock when configured and falls back to deterministic rule-based answers when it is not.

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

Only the selected stream (serial or MQTT) is analysed, stored, alarmed, and displayed. Streams never affect one another, and switching streams resets filter state and scopes history, alerts, and assistant context to the active stream. See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the full service and data-flow reference.

### Telemetry pipeline

1. A gateway or MQTT broker delivers a telemetry packet.
2. The node registry matches the packet to a node and its mesh network.
3. The normalizer maps the payload to the unified sensor schema and marks absent sensors as `NOT_CONNECTED` / `null`.
4. Kalman filtering, EWMA/CUSUM statistics, Isolation Forest scoring, and multi-sensor hazard fusion run.
5. Readings are buffered in memory and flushed to PostgreSQL in multi-row transactions while live updates are broadcast over WebSocket.

## Technology stack

| Layer | Technology |
| :--- | :--- |
| Firmware | ESP32, Arduino C++, painlessMesh, ArduinoJson, PZEM004Tv30 |
| Backend | Python 3.10+, FastAPI, Uvicorn, asyncpg, PostgreSQL, PySerial, aiomqtt, scikit-learn |
| Realtime | WebSocket, optional Redis pub/sub |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4, Recharts, Leaflet, three.js |
| AI | Amazon Bedrock with guardrails, optional Ollama provider, rule-based fallback |
| Deployment | Docker Compose, Nginx, AWS Lightsail/CloudFront notes in `deploy/aws/` |

All fonts and icons are bundled locally through NPM packages (`@fontsource/*`, `lucide-react`). No external CDNs are used in the dashboard; only map tiles are fetched at runtime.

## Requirements

- Python 3.10 or newer
- Node.js version declared in [`frontend/.nvmrc`](frontend/.nvmrc) (Node 24)
- PostgreSQL 14 or newer
- Redis is optional for local development and is used for distributed rate limiting and WebSocket fan-out in multi-replica deployments

## Install and run

Clone the repository, then run setup from its root on Windows:

```powershell
git clone https://github.com/om29dev/vishwakarma-awards.git
Set-Location vishwakarma-awards
.\scripts\setup-backend.ps1
.\scripts\setup-frontend.ps1
```

The backend setup creates its virtual environment in `backend/.venv`, installs dependencies, copies `backend/.env.example` to `backend/.env` when needed, and initializes the database. Review the generated environment file and supply local database credentials before starting services. Never publish `.env` files.

Start the complete stack:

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
| Health check | http://127.0.0.1:8000/api/health |

### Manual setup

If you are not using the PowerShell scripts:

```powershell
# Backend
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
python scripts\init_postgres.py
uvicorn app.main:app --host 127.0.0.1 --port 8000

# Frontend (in a second terminal)
cd frontend
npm install
npm run dev
```

## Configuration

Backend settings live in `backend/.env`, created from [`backend/.env.example`](backend/.env.example). Important groups:

| Keys | Purpose |
| :--- | :--- |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | PostgreSQL connection |
| `BATCH_FLUSH_INTERVAL_MS`, `BATCH_BUFFER_MAX_SIZE` | Batch write cadence and size |
| `SERVER_HOST`, `SERVER_PORT` | HTTP server binding |
| `STREAM_SOURCE`, `SERIAL_PORT`, `SERIAL_BAUD` | Serial ingestion and default stream |
| `MQTT_ENABLED`, `MQTT_BROKER_HOST`, `MQTT_BROKER_PORT`, `MQTT_TOPIC`, credentials | MQTT ingestion |
| `AUTH_MODE`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `AUTH_SECRET` | Authentication configuration |
| `BEDROCK_MODEL_ID`, `BEDROCK_GUARDRAIL_ID`, `BEDROCK_GUARDRAIL_VERSION`, `AWS_REGION` | Assistant model and guardrail |
| `AI_PROVIDER`, `OLLAMA_HOST`, `OLLAMA_MODEL` | Optional local AI provider |
| `REDIS_ENABLED`, `REDIS_URL` | Optional Redis integration |
| `TELEMETRY_RETENTION_DAYS`, `FORECAST_RETENTION_DAYS` | Data retention |

Frontend settings live in `frontend/.env.local`, created from [`frontend/.env.example`](frontend/.env.example). All keys are optional:

| Key | Purpose |
| :--- | :--- |
| `VITE_API_URL` | Backend address. Blank uses port 8000 on the host serving the dashboard |
| `VITE_TEAM_NAME`, `VITE_INSTITUTE_NAME` | Team card shown in the sidebar |

For optional Amazon Bedrock features, configure the AWS region, model, and guardrail values documented in `backend/.env.example`. For container deployment, see [`docker-compose.yml`](docker-compose.yml) and the deployment notes in [`docs/AWS_INTEGRATION_PLAN.md`](docs/AWS_INTEGRATION_PLAN.md) and [`deploy/aws/README.md`](deploy/aws/README.md).

## API and WebSocket

- REST endpoints are grouped under `/api/*` (auth, users, nodes, telemetry, alerts, forecast, stream, ports, MQTT, assistant, and health).
- Interactive OpenAPI documentation is available at `/docs` when the backend is running.
- The telemetry WebSocket is available at `/ws`. Clients receive the active stream metadata on connect, followed by normalized and enriched telemetry packets.
- Authentication uses `AUTH_MODE=cognito` (default) or `AUTH_MODE=alb`, with an `off` development mode available for local work only.

## Verification

Run backend checks (database-backed tests require PostgreSQL):

```powershell
Push-Location backend
ruff check .
python -m pytest --cov=app --cov=main --cov-fail-under=85
Pop-Location
```

Run frontend checks:

```powershell
Push-Location frontend
npm run lint
npm run typecheck
npm run coverage
npm run build
Pop-Location
```

The CI workflow in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) also validates Docker Compose/Nginx configuration and runs CodeQL and secret scanning. End-to-end browser tests require PostgreSQL and the backend Python environment; see [`frontend/README.md`](frontend/README.md).

## Deployment

- **Local containers:** [`docker-compose.yml`](docker-compose.yml) defines PostgreSQL, Redis, backend, and Nginx services.
- **AWS Lightsail + CloudFront:** [`docker-compose.aws.yml`](docker-compose.aws.yml) and [`deploy/aws/README.md`](deploy/aws/README.md) describe the low-cost production layout.
- **AWS integration plan:** [`docs/AWS_INTEGRATION_PLAN.md`](docs/AWS_INTEGRATION_PLAN.md) covers the proposed private-VPC architecture.
- **CI/CD and secrets:** GitHub Actions workflows live in `.github/workflows/`. Never commit `.env` files, account credentials, private keys, or other secrets; use GitHub Secrets or a managed secret store.

## Security

- Keep `.env`, `secrets/`, generated credentials, and local board flash folders out of version control. They are listed in [`.gitignore`](.gitignore).
- Use strong database credentials and restrict network exposure of PostgreSQL, Redis, MQTT, and the backend.
- Enable HTTPS and security headers in production (Nginx/Caddy templates include HSTS, CSP, and related headers).
- Report vulnerabilities privately as described in [`SECURITY.md`](SECURITY.md).

## Project layout

```text
vishwakarma-awards/
|-- backend/       FastAPI services, telemetry ingestion, analytics, persistence, tests
|-- frontend/      React + TypeScript dashboard and browser tests
|-- firmware/      ESP32 mesh sensor nodes and gateway reference sketches
|-- gateway/       Gateway serial/MQTT bridge
|-- shared/        Shared telemetry contract and examples
|-- docs/          Architecture notes, integration plan, screenshots
|-- scripts/       Windows setup, startup, and deployment helpers
|-- deploy/        AWS deployment configuration
|-- nginx/         Nginx reverse proxy configuration
|-- ARCHITECTURE.md
|-- CONTRIBUTING.md
|-- SECURITY.md
`-- LICENSE
```

See the backend and frontend READMEs for subsystem-specific guidance. The project audit is tracked in [`PROJECT_AUDIT.md`](PROJECT_AUDIT.md).

## Documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) - system design, pipeline, schema, and deployment notes
- [`backend/README.md`](backend/README.md) - backend layout, data path, settings, and tests
- [`frontend/README.md`](frontend/README.md) - dashboard stack, layout, rules, and commands
- [`firmware/README.md`](firmware/README.md) - ESP32 pinouts, mesh protocol, and flashing notes
- [`docs/README.md`](docs/README.md) - documentation index
- [`CONTRIBUTING.md`](CONTRIBUTING.md) - pull request requirements
- [`SECURITY.md`](SECURITY.md) - security policy
- [`AUTHORS.md`](AUTHORS.md) - project team

## Team

NIRIKSHA was developed by:

- **Madhav Khobare**
- **Om Bharambe**
- **Sidhant Mattoo**
- **Atharva Lokhande**

## Contributing

1. Never commit AWS account IDs, regions, API keys, tokens, or `.env` files.
2. Ensure backend, frontend, AWS, and security checks pass in CI.
3. Do not disable or weaken authentication, MFA, firewall rules, or security headers.
4. Keep commits focused with clear, single-line commit messages.
5. All pull requests require review before merging into `main`.

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for details.

## License

This project is licensed under the MIT License. See [`LICENSE`](LICENSE).
