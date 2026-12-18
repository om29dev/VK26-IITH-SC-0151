import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const WEB = 'http://localhost:5199';
const venv = resolve('../backend/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.E2E_PYTHON ?? (existsSync(venv) ? venv : 'python');

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.ts',
  // One backend and one database are shared, so the specs run one after another
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: WEB, viewport: { width: 1440, height: 900 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    { command: `"${python}" ../backend/tests/e2e_server.py`, url: 'http://127.0.0.1:8000/api/nodes', reuseExistingServer: false, timeout: 120_000 },
    { command: 'npm run dev -- --port 5199 --strictPort', url: WEB, reuseExistingServer: false }
  ]
});
