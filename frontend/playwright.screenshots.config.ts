import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// README screenshots: the test backend and its fake boards on spare ports, so a running dev stack is left alone
const API_PORT = 8010;
const WEB = 'http://localhost:5198';
const venv = resolve('../backend/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.E2E_PYTHON ?? (existsSync(venv) ? venv : 'python');

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.shots.ts',
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: 'list',
  use: { baseURL: WEB, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    {
      command: `"${python}" ../backend/tests/e2e_server.py`,
      url: `http://127.0.0.1:${API_PORT}/api/nodes`,
      env: { E2E_PORT: String(API_PORT), E2E_DB_NAME: process.env.E2E_DB_NAME ?? 'niriksha_shots_e2e' },
      reuseExistingServer: false,
      timeout: 120_000
    },
    {
      command: 'npm run dev -- --port 5198 --strictPort --bypass-lock',
      url: WEB,
      env: { VITE_API_URL: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: false
    }
  ]
});
