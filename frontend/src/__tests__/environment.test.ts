import { afterEach, describe, expect, it, vi } from 'vitest';

const load = async () => {
  vi.resetModules();
  return { ...(await import('../constants/api')), ...(await import('../constants/operator')) };
};

describe('settings from the environment', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('finds the backend beside the dashboard and names no team by default', async () => {
    for (const key of ['VITE_API_URL', 'VITE_TEAM_NAME', 'VITE_INSTITUTE_NAME']) vi.stubEnv(key, '');
    const { API_BASE, WS_URL, OPERATOR } = await load();
    expect(API_BASE).toBe(`${window.location.protocol}//${window.location.hostname}:8000`);
    expect(WS_URL).toBe(`ws://${window.location.hostname}:8000/ws`);
    expect(OPERATOR).toEqual({ team: '', institute: '' });
  });

  it('uses the configured address and people', async () => {
    vi.stubEnv('VITE_API_URL', 'https://site.example/');
    vi.stubEnv('VITE_TEAM_NAME', 'Night shift');
    const { API_BASE, WS_URL, OPERATOR } = await load();
    expect([API_BASE, WS_URL]).toEqual(['https://site.example', 'wss://site.example/ws']);
    expect(OPERATOR).toMatchObject({ team: 'Night shift' });
  });
});
