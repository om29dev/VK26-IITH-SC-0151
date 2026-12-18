---
name: postgres-asyncpg-iot
description: >-
  High-throughput PostgreSQL database schema, asyncpg connection pooling,
  in-memory multi-row batch buffering, and query optimization for IoT telemetry and alert workflows.
---

# PostgreSQL & asyncpg IoT Ingestion Skill

Documents time-series telemetry persistence and the Assign -> Track -> Resolve alert workflow in `backend/app/db/`.

## Core Modules (`backend/app/db/`)

- `connection.py`: Creates long-lived `asyncpg.Pool` (`min_size`, `max_size` from `.env`), supports runtime reconfiguration (`reconnect_db`), and falls back gracefully if Postgres is offline.
- `schema.py`: Defines `telemetry` (electrical, ultrasonic water depth, 6-axis IMU kinematics, `anomaly_score`, `is_ml_anomaly`, `sensors_json`) and `alerts` (`status`: `UNRESOLVED | ASSIGNED | IN_PROGRESS | RESOLVED`, `assigned_to`, `assigned_at`, `notes`, `updated_at`, `resolved_at`, `resolved_by`), plus B-tree indexes and optional TimescaleDB hypertable activation.
- `buffer.py`: `buffer_insert_telemetry()`, `flush_buffer_now()` (`executemany`), and `batch_flush_worker()`.
- `telemetry_repo.py`: `get_recent_telemetry()`, paginated `get_telemetry_history()`, aggregated `get_telemetry_stats()`, and `clear_telemetry()`.
- `alerts_repo.py`: `record_alert_if_new()` (deduplicates against open `UNRESOLVED`/`ASSIGNED`/`IN_PROGRESS` alerts), `assign_alert()`, `update_alert_status()`, `resolve_alert()`, `resolve_multiple_alerts()`, and `resolve_all_alerts()`.

## Commands

```powershell
python backend/scripts/init_postgres.py
python backend/scripts/clean_db.py
```
