import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { classifyPole } from '../hooks/useNirikshaStatus';
import { DashboardOverview } from '../components/dashboard/overview/DashboardOverview';
import { resetLayout, setLayout } from '../state/nodes';
import { makeLayout } from './helpers';
import type { PoleState, TelemetryPacket, WebSocketFloodForecast } from '../types/telemetry';

// Leaflet needs a real layout engine; the card's own labels are what matter here
vi.mock('../components/map/LeafletPoleMap', () => ({ LeafletPoleMap: () => null }));

const online: PoleState = { isDown: false, isOffline: false, secondsSince: 1 };
const offline: PoleState = { isDown: false, isOffline: true, secondsSince: null };

const packet = (overrides: Partial<TelemetryPacket> = {}): TelemetryPacket =>
  ({
    pole_id: 1,
    timestamp: 1_800_000_000,
    water_depth: 4.2,
    voltage: 0.4,
    is_upright: true,
    is_ml_anomaly: false,
    sensors: { water_depth: { status: 'CONNECTED', val: 4.2 } },
    ...overrides
  }) as TelemetryPacket;

const readyForecast = (peak: number, rate = 0.1): WebSocketFloodForecast => ({
  status: 'MODEL_READY',
  rise_rate_cm_per_minute: rate,
  horizons: { '5': peak - 2, '10': peak - 1, '15': peak }
});

describe('classifyPole', () => {
  it('reports offline when no packet has arrived', () => {
    expect(classifyPole(1, null, offline, undefined, 10).condition).toBe('offline');
  });

  it('warns, without raising a critical state, when depth reaches the site threshold', () => {
    const info = classifyPole(1, packet({ water_depth: 12, sensors: { water_depth: { status: 'CONNECTED', val: 12 } } } as Partial<TelemetryPacket>), online, undefined, 10);
    expect(info.condition).toBe('warning');
    expect(info.depthCm).toBe(12);
  });

  it('warns when the FloodCast forecast reaches the threshold or water rises fast', () => {
    expect(classifyPole(1, packet(), online, readyForecast(11), 10).condition).toBe('warning');
    expect(classifyPole(1, packet(), online, readyForecast(6, 0.8), 10).condition).toBe('warning');
    expect(classifyPole(1, packet(), online, readyForecast(6), 10).condition).toBe('normal');
  });

  it('never reports a depth for a pole whose depth sensor is not connected', () => {
    const info = classifyPole(3, packet({ pole_id: 3, water_depth: null, sensors: { water_depth: { status: 'NOT_CONNECTED', val: null } } } as Partial<TelemetryPacket>), online, undefined, null);
    expect(info.depthCm).toBeNull();
    expect(info.condition).toBe('normal');
  });
});

describe('DashboardOverview without telemetry', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    setLayout(makeLayout());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    resetLayout();
  });

  it('shows unavailable states instead of invented readings', () => {
    const states: Record<number, PoleState> = { 1: offline, 2: offline, 3: offline };
    render(
      <DashboardOverview
        latestByNode={{}}
        poleStateMap={states}
        forecastByPole={{}}
        telemetryHistory={[]}
        alerts={[]}
        unresolvedCount={0}
        hazards={[]}
        thresholds={{}}
        databaseOk={null}
        selectedPoleId={2}
        onSelectPole={() => {}}
        wsConnected={false}
        serialConnected={false}
        mqttConnected={false}
        onViewAlerts={() => {}}
        onViewMap={() => {}}
        onSetUpSite={() => {}}
      />
    );

    expect(screen.getByText('No depth readings')).toBeTruthy();
    expect(screen.getByText('0 online')).toBeTruthy();
    expect(screen.getByText('No alerts recorded')).toBeTruthy();
    expect(screen.getByLabelText('Sensors: No serial or MQTT link')).toBeTruthy();
    expect(screen.getByText('3 of 3 Systems Degraded')).toBeTruthy();
    expect(screen.getByText('No water-level readings in this window')).toBeTruthy();

    const map = screen.getByLabelText(/live sensor map/i);
    expect(map).toBeTruthy();
    expect(screen.getByText('No battery readings in this window')).toBeTruthy();
    expect(screen.getByText('No voltage readings in this window')).toBeTruthy();
  });
});
