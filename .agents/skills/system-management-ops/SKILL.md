---
name: system-management-ops
description: >-
  Setting up, starting and checking the NIRIKSHA stack on Windows with the scripts/ PowerShell
  files. Use when asked to install, run, or diagnose the running services.
---

# Operations

| Task | Command |
| :--- | :--- |
| Set up backend (venv, deps, `.env`, schema) | `.\scripts\setup-backend.ps1` |
| Set up dashboard | `.\scripts\setup-frontend.ps1` |
| Start backend on 8000 | `.\scripts\start-backend.ps1` (`-Reload` while developing) |
| Start dashboard on 5173 | `.\scripts\start-frontend.ps1` |

Start the backend with the script: on Windows it adds `--loop asyncio:SelectorEventLoop`, which `aiomqtt` needs.

Checks: `GET /api/health`, `GET /api/stream`, `GET /api/ports` on `http://127.0.0.1:8000`. API reference at `/docs`.
Database: `python backend/scripts/init_postgres.py` creates the schema. `backend/scripts/clean_db.py` deletes data, so ask first.
