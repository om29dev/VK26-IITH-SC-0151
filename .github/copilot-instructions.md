# Copilot Instructions

- Follow the repository rules in `AGENTS.md`.
- Backend uses FastAPI, asyncpg (PostgreSQL), PySerial, MQTT, and scikit-learn.
- Frontend uses React, TypeScript, Vite, Tailwind CSS, and Vitest.
- Keep telemetry streams (serial, MQTT) strictly isolated.
- Never commit secrets, API keys, or `.env` files.
- Never use external CDN links in `index.html` or CSS; all fonts and icons must be bundled.
