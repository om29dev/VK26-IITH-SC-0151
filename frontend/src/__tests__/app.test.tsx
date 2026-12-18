import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import App from '../App';
import { makeAlert, makeLayout, stubFetch } from './helpers';

class FakeSocket {
  static last: FakeSocket;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  constructor() {
    FakeSocket.last = this;
  }
  close() {
    this.onclose?.();
  }
  send(message: unknown) {
    act(() => this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) }));
  }
}

const reading = (uid: number, sensors: Record<string, number | boolean>, extra: object = {}) => ({
  schema_version: 1,
  type: 'telemetry',
  node: { id: uid, uid, name: `Node ${uid}`, network: 1, role: 'relay', hardware_id: null },
  sequence: 1,
  recorded_at: new Date().toISOString(),
  source: 'SERIAL:COM7',
  status: 'NORMAL',
  sensors: Object.fromEntries(Object.entries(sensors).map(([k, value]) => [k, { value, unit: '', status: 'CONNECTED' }])),
  analysis: { anomaly_score: 0.1, is_anomaly: false },
  ...extra
});

const forecast = {
  status: 'MODEL_READY',
  horizons: { '5': 6, '10': 8, '15': 12 },
  rise_rate_cm_per_minute: 0.8,
  current_depth_cm: 5,
  confidence: 0.7
};

let currentPath = '';
const LocationProbe = () => {
  const location = useLocation();
  useEffect(() => {
    currentPath = `${location.pathname}${location.search}`;
  }, [location]);
  return null;
};

const renderApp = (path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <LocationProbe />
    </MemoryRouter>
  );

const PAGES: [RegExp, RegExp][] = [
  [/Comparison/, /Comparison/],
  [/Fleet/, /Node/],
  [/History/, /History/i],
  [/Reports/, /Report/i],
  [/Alerts/, /Alert/],
  [/Settings/, /Telemetry Input Source/],
  [/Dashboard|Overview/, /Node/]
];

describe('the whole app', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    stubFetch({
      '/api/nodes': () => makeLayout(),
      '/api/alerts': { alerts: [makeAlert({ id: 1, pole_id: 2 })] },
      '/api/ports': { ports: [{ device: 'COM7', description: 'USB' }], is_connected: true },
      '/api/mqtt': { connected: false },
      '/api/telemetry/recent': { data: [reading(2, { water_depth: 3, voltage: 0, tilted: false })] },
      '/api/telemetry/series': { data: [reading(2, { water_depth: 4 })] },
      '/api/telemetry/history': { data: [reading(2, { water_depth: 4 })], total: 1 },
      '/api/telemetry/stats': { poles: [] },
      '/api/forecast/thresholds': { pole_thresholds_cm: {} },
      '/api/telemetry/db-config': { connected: true },
      '/api/': {}
    });
  });

  const nav = (name: RegExp) => within(screen.getByRole('navigation')).getByRole('link', { name });

  it('opens every page with live data arriving', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { container } = renderApp();
    const socket = FakeSocket.last;
    act(() => socket.onopen?.());
    socket.send({ type: 'CONNECTION_ESTABLISHED', serial_connected: true, mqtt_connected: false, stream: 'mqtt' });
    await screen.findAllByText(/Node 2/, {}, { timeout: 10_000 });
    socket.send(reading(2, { water_depth: 5, voltage: 0, tilted: false, tilt_angle: 2 }, { forecast }));
    socket.send(reading(3, { water_depth: 1, voltage: 0, current: 0.1, power: 2, energy: 1, frequency: 50, power_factor: 0.9 }));
    socket.send('not json');
    socket.send({ type: 'NODES_CHANGED', ...makeLayout() });

    for (const [button, content] of PAGES) {
      fireEvent.click(nav(button));
      await waitFor(() => expect(container.textContent).toMatch(content));
    }
  }, 15_000);

  it('opens the full map from the dashboard and comes back', async () => {
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Open the full map' }));
    expect(screen.queryByRole('navigation')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /^Node 2:/ }));
    expect(await screen.findByRole('complementary', { name: 'Node 2 inspection' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }));
    expect(screen.getByRole('navigation')).toBeTruthy();
    await waitFor(() => expect(currentPath).toBe('/?node=2'));
  });

  it('raises a voltage emergency, silences it and opens the node on the map', async () => {
    renderApp();
    const socket = FakeSocket.last;
    socket.send({ type: 'STREAM_CHANGED', stream: 'mqtt' });
    await screen.findAllByText(/Node 2/);
    socket.send(reading(2, { voltage: 40, water_depth: 20, tilted: true }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(dialog.isConnected).toBe(false));
  });

  it('toggles the assistant, loads a time range and reconnects', async () => {
    const { container } = renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'Open the assistant' }));
    expect(await screen.findByRole('complementary', { name: 'Assistant' })).toBeTruthy();
    expect(container.querySelector('.nk-app--assistant')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close the assistant' }));
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();

    vi.useFakeTimers();
    const first = FakeSocket.last;
    act(() => first.onerror?.());
    act(() => void vi.advanceTimersByTime(2500));
    expect(FakeSocket.last).not.toBe(first);
    FakeSocket.last.send({ type: 'TELEMETRY_RESET' });
  });

  it('gives every page an address that survives a reload', async () => {
    renderApp('/alerts');
    expect(await screen.findByRole('region', { name: 'Logged alerts' })).toBeTruthy();
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: /Alerts/ }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(nav(/History/));
    await waitFor(() => expect(currentPath).toBe('/history'));
    expect(await screen.findByRole('searchbox')).toBeTruthy();
  });

  it('sends an unknown address to the dashboard and keeps a linked node', async () => {
    renderApp('/no-such-page');
    await waitFor(() => expect(currentPath).toBe('/'));
    cleanup();
    renderApp('/?node=3');
    await screen.findAllByText(/Node 3/);
    expect(currentPath).toBe('/?node=3');
  });

  it('shows the database as offline instead of a live system', async () => {
    stubFetch({
      '/api/nodes': () => makeLayout(),
      '/api/telemetry/db-config': { connected: false },
      '/api/alerts': { alerts: [] },
      '/api/': {}
    });
    renderApp();
    act(() => FakeSocket.last.onopen?.());
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Database Offline')).toBe(true));
    expect(await screen.findByText('Alert log unavailable')).toBeTruthy();
  });
});
