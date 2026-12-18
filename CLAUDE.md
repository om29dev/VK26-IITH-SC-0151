# NIRIKSHA

Utility-pole hazard monitoring: ESP32 mesh -> serial or MQTT -> FastAPI -> PostgreSQL and WebSocket -> React dashboard.
The project rules are in AGENTS.md and apply in full:

@AGENTS.md

## Before writing anything: check it does not exist

1. Search the code for the feature. Most of the product is already built (table below).
2. Read [PROJECT_AUDIT.md](PROJECT_AUDIT.md). It is the to-do list: `[x]` is done (do not redo), `[ ]` is open. Some open items may be stale, so confirm in the code first.
3. Run `git status`. Uncommitted changes are work in progress: build on them, never revert or overwrite them.
4. Load the matching skill from `.claude/skills/`.

When you finish an audit item, tick it and add one **Done:** line. Record lasting design changes in [ARCHITECTURE.md](ARCHITECTURE.md). Do not create new status or summary files.

## What already exists

| Need | Where |
| :--- | :--- |
| Ingestion (serial, many gateways, MQTT, stream choice) | `backend/app/protocols/` |
| Packet pipeline | `ingest_packet` in `backend/app/main.py` |
| Kalman, EWMA/CUSUM, IsolationForest, fusion, tilt | `backend/app/analytics/` |
| Hazard limits | `backend/app/core/hazards.py` |
| Database pool, batch buffer, repositories, schema | `backend/app/db/` |
| Water-level forecast (XGBoost) | `backend/app/forecasting/` |
| Assistant with tools | `backend/app/ai/`, `frontend/src/components/assistant/` |
| Node layout and registry | `backend/app/nodes/`, `frontend/src/state/nodes.ts` |
| REST and WebSocket routes | `backend/app/routers/` |
| Pages | `frontend/src/components/views/`, `components/dashboard/overview/` |
| Shared UI, theme, backend address | `components/ui/primitives.tsx`, `theme/tokens.ts`, `constants/api.ts` |
| Live data, alerts, alarm sound | `frontend/src/hooks/` |
| Test fakes | `backend/tests/support/`, `frontend/e2e/` |

## Use libraries, not hand-rolled code

Order of preference: something in this repo, then the standard library or platform, then an installed dependency, then a well-maintained new one.

Installed: FastAPI, Pydantic v2, asyncpg, httpx, aiomqtt, pyserial, scikit-learn, XGBoost, pandas, pytest, ruff; React 19, Vite, TypeScript, Recharts, Leaflet, three.js, lucide-react, clsx, Vitest, Testing Library, Playwright, oxlint.

- Look up current library APIs with the context7 tools before using anything you are unsure of. Do not write from memory against old versions.
- For a solved problem that nothing installed covers (routing, server-state caching, database migrations, rate limiting, authentication, form validation), propose an established library and say why before adding it. Do not build your own.
- New dependencies go in `backend/requirements*.txt` or `frontend/package.json`, and follow the no-CDN rule.
- Tailwind is **not** installed although AGENTS.md uses its class names. Treat those as colour and spacing targets, and style with the existing CSS and theme tokens.

## Commands

```powershell
.\scripts\setup-backend.ps1;  .\scripts\setup-frontend.ps1
.\scripts\start-backend.ps1   # http://127.0.0.1:8000
.\scripts\start-frontend.ps1  # http://localhost:5173
```

Before calling a change finished, use the `verify-and-ci` skill. Short form:

```powershell
cd backend;  ruff check .; python -m pytest --cov          # needs PostgreSQL
cd frontend; npm run lint; npm run typecheck; npm run coverage; npm run build
```

CI also runs `npm run e2e` (stop the backend on port 8000 first) and compiles the firmware.

## Hard limits

- `firmware/` is read-only (also blocked in `.claude/settings.json`).
- No simulator, mock data or sample values outside tests.
- `.env` files hold secrets: use the `.env.example` files as the reference.
- Commit or push only when asked.

## Claude tooling

Project plugins are listed in `.claude/settings.json`: context7 (library docs), playwright (check the UI in a real browser), pyright-lsp and typescript-lsp (need `npm i -g pyright typescript-language-server typescript@6`), security-guidance, frontend-design (the light theme in AGENTS.md wins over it), claude-md-management.

Skill text lives in `.agents/skills/`; `.claude/skills/` only points to it. Edit the `.agents` copy.

## Token-efficient mode

- Be direct and concise. No greetings, filler, recaps or unasked follow-ups.
- Give the answer, code or steps first. Explain only decisions and trade-offs.
- Search before reading, and read only the part of a file you need. Ask before reading large files, running wide searches or rewriting whole documents when a targeted snippet or diff would do.
- If a request is ambiguous or lacks critical context, ask 1-2 short questions before heavy work.
