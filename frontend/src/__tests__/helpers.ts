import { vi } from 'vitest';
import type { Layout, NodeInfo } from '../state/nodes';
import type { PersistentAlert, TelemetryPacket } from '../types/telemetry';

export const makeNode = (uid: number, overrides: Partial<NodeInfo> = {}): NodeInfo => ({
  uid,
  number: uid,
  name: `Node ${uid}`,
  network: 1,
  role: 'relay',
  lat: 18.52 + uid / 1000,
  lng: 73.85 + uid / 1000,
  radius: 170,
  sensors: ['water_depth', 'voltage', 'tilt_switch', 'battery'],
  hardware_id: null,
  placed: true,
  ...overrides
});

/** Three nodes: a gateway with no sensors and two relays. */
export const makeLayout = (): Layout => ({
  networks: [{ number: 1, name: 'Network 1', serial_port: null }],
  nodes: [
    makeNode(1, { role: 'gateway', sensors: [] }),
    makeNode(2),
    makeNode(3)
  ]
});

export const makePacket = (overrides: Partial<TelemetryPacket> = {}): TelemetryPacket => ({
  seq: 1,
  timestamp: Date.now() / 1000,
  pole_id: 2,
  status: 'NORMAL',
  is_upright: true,
  voltage: 0.4,
  water_depth: 4.2,
  distance: 65.8,
  rise_rate: 0.0,
  us_quality: 98,
  spikes_rejected: 0,
  battery_pct: 88,
  battery_v: 4.05,
  anomaly_score: 0.2,
  is_ml_anomaly: false,
  ...overrides
});

export const makeAlert = (overrides: Partial<PersistentAlert> = {}): PersistentAlert => ({
  id: 1,
  pole_id: 2,
  alert_type: 'voltage_surge',
  severity: 'critical',
  title: 'Voltage in water',
  description: 'Voltage above 5 V',
  trigger_value: 9.2,
  unit: 'V',
  status: 'UNRESOLVED',
  triggered_at: '2026-12-13T10:00:00Z',
  ...overrides
});

type Handler = unknown | ((url: string, init?: RequestInit) => unknown);

/**
 * Replaces fetch with a table of path fragments to JSON answers. The longest
 * matching fragment wins; anything unlisted answers 404.
 */
export function stubFetch(routes: Record<string, Handler>) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = Object.keys(routes)
      .filter((fragment) => url.includes(fragment))
      .sort((a, b) => b.length - a.length)[0];
    if (!key) return new Response(JSON.stringify({ detail: 'not found' }), { status: 404 });
    const handler = routes[key];
    const result = typeof handler === 'function' ? (handler as (u: string, i?: RequestInit) => unknown)(url, init) : handler;
    return result instanceof Response ? result : new Response(JSON.stringify(result), { status: 200 });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
