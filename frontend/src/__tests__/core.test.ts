import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAlerts } from '../hooks/useAlerts';
import { useEmergencyAudio } from '../hooks/useEmergencyAudio';
import {
  classifyPole,
  hasDepthSensor,
  useDatabaseConnected,
  useRollingSample,
  useSiteThresholds
} from '../hooks/useNirikshaStatus';
import { useMapStatus } from '../hooks/useNodeConditions';
import { changeLayout, fetchLayout, getLayout, getNode, nodeLabel, nodeTitle, roleLabel, setLayout } from '../state/nodes';
import { pairByTime, trimPerPole } from '../utils/telemetrySeries';
import { readTilt, tiltSwitchText } from '../utils/tilt';
import { fromWire, fromWireList, isTelemetry } from '../utils/wire';
import { makeAlert, makeLayout, makePacket, stubFetch } from './helpers';

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../shared/telemetry.example.json'), 'utf-8'));

describe('the wire format shared with the backend', () => {
  it('reads the same example document the backend tests produce', () => {
    expect(isTelemetry(fixture)).toBe(true);
    const reading = fromWire(fixture);
    expect(reading).toMatchObject({
      pole_id: 1,
      seq: 202,
      source: 'SERIAL:COM3',
      water_depth: 4.5,
      voltage: 0,
      is_upright: true,
      anomaly_score: 0.307,
      is_ml_anomaly: false
    });
    expect(reading.temperature).toBeNull();
    expect(reading.mq2).toBeNull();
    expect(reading.tilt_angle).toBeNull();
    expect(reading.fire_combustion_index).toBeNull();
    expect(reading.timestamp).toBeCloseTo(1797176461.408, 2);
    expect(reading.sensors?.tilt).toMatchObject({ val: 1, status: 'CONNECTED' });
  });

  it('ignores anything that is not telemetry', () => {
    expect(isTelemetry(null)).toBe(false);
    expect(fromWireList('nothing')).toEqual([]);
    expect(fromWireList([{ type: 'NEW_ALERT' }, fixture])).toHaveLength(1);
    const bare = fromWire({ ...fixture, sensors: { tilted: { value: true, unit: null, status: 'CONNECTED' } } });
    expect(bare).toMatchObject({ is_upright: false, water_depth: null });
    expect(fromWire({ ...fixture, sensors: {} }).sensors?.tilt).toMatchObject({ val: null, status: 'NOT_CONNECTED' });
  });
});

describe('tilt readings', () => {
  it('reads tilt switch state and returns 0 when missing', () => {
    expect(readTilt(null)).toBeNull();
    expect(readTilt(makePacket({ is_upright: null }))).toBeNull();
    expect(readTilt(makePacket({ is_upright: false }))).toBe(true);
    expect(readTilt(makePacket({ is_upright: true }))).toBe(false);
    expect(tiltSwitchText(makePacket({ is_upright: false }))).toBe('Tilted');
    expect(tiltSwitchText(null)).toBe('0');
  });
});

describe('telemetry series', () => {
  it('trims each node on its own and pairs two nodes by time', () => {
    const rows = [1, 2, 3, 4].map((t) => makePacket({ pole_id: t % 2 === 0 ? 2 : 3, timestamp: t * 10 }));
    expect(trimPerPole(rows, 1).map((p) => p.timestamp)).toEqual([30, 40]);
    const pairs = pairByTime([...rows, makePacket({ pole_id: 9, timestamp: 1 })], 3, 2, 20);
    expect(pairs.map((p) => [p.timestamp, p.a?.pole_id ?? null, p.b?.pole_id ?? null])).toEqual([
      [0, 3, null],
      [20, 3, 2],
      [40, null, 2]
    ]);
  });
});

describe('site layout store', () => {
  it('labels nodes and ignores a malformed layout', () => {
    setLayout(makeLayout());
    setLayout(null);
    setLayout({ networks: [] });
    expect(getLayout().nodes).toHaveLength(3);
    expect(nodeLabel(99)).toBe('Node 99');
    const node = getNode(1)!;
    expect(roleLabel(node)).toBe('Gateway, network 1');
    expect(roleLabel({ role: 'relay', network: 2 })).toBe('Relay, network 2');
    expect(nodeTitle({ number: 1, name: 'Bridge' })).toBe('Node 1, Bridge');
    setLayout({ nodes: [] });
    expect(getLayout().networks).toEqual([]);
  });

  it('loads and changes the layout, reporting refusals', async () => {
    stubFetch({ '/api/nodes': () => makeLayout() });
    await fetchLayout();
    expect(getLayout().nodes).toHaveLength(3);
    expect(await changeLayout('/api/nodes', 'POST', {})).toBeNull();
    stubFetch({ '/api/nodes': () => new Response('{"detail":[1]}', { status: 422 }) });
    expect(await changeLayout('/api/nodes', 'POST')).toBe('That change was rejected.');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fetchLayout();
    expect(await changeLayout('/api/nodes', 'POST')).toBe('The backend is not reachable.');
  });
});

describe('node condition', () => {
  const online = { isDown: false, isOffline: false, secondsSince: 1 };
  const forecast = { status: 'MODEL_READY', horizons: { '5': 20, '10': 22, '15': 25 }, rise_rate_cm_per_minute: 1 } as never;

  it('ranks critical above warning above normal', () => {
    const quiet = makePacket({ water_depth: 2, voltage: 0 });
    expect(classifyPole(1, null, online, undefined, null).reasons).toEqual(['No telemetry received']);
    expect(classifyPole(1, quiet, { isDown: false, isOffline: true, secondsSince: null }, undefined, null).condition).toBe('offline');
    expect(classifyPole(1, quiet, online, undefined, null).condition).toBe('normal');
    const flood = classifyPole(1, makePacket({ water_depth: 18, voltage: 0, is_ml_anomaly: true }), online, forecast, 10);
    expect(flood.condition).toBe('warning');
    expect(flood.reasons).toHaveLength(4);
    const live = classifyPole(1, makePacket({ voltage: 12 }), { ...online, isDown: true }, undefined, null);
    expect(live.condition).toBe('critical');
    expect(live.reasons).toHaveLength(2);
  });

  it('only counts a depth sensor that is connected', () => {
    expect(hasDepthSensor(null)).toBe(false);
    expect(hasDepthSensor(makePacket({ sensors: undefined, water_depth: 3 }))).toBe(true);
    expect(hasDepthSensor(makePacket({ sensors: { water_depth: { val: null, status: 'NOT_CONNECTED', unit: 'cm' } } }))).toBe(false);
  });

  it('reduces conditions to what the map draws', () => {
    const { result } = renderHook(() =>
      useMapStatus({
        1: { condition: 'warning', reasons: ['Water at 12.0 cm, limit 10 cm'], depthCm: 12 },
        2: { condition: 'offline', reasons: [], depthCm: null }
      })
    );
    expect(result.current[1]).toEqual({ online: true, hazard: 'Water at' });
    expect(result.current[2]).toEqual({ online: false, hazard: null });
  });
});

describe('polling hooks', () => {
  it('reads thresholds and database health', async () => {
    stubFetch({ '/api/forecast/thresholds': { pole_thresholds_cm: { '2': 9 } }, '/api/telemetry/db-config': { connected: true } });
    const thresholds = renderHook(() => useSiteThresholds());
    const database = renderHook(() => useDatabaseConnected());
    await waitFor(() => expect(thresholds.result.current[2]).toBe(9));
    await waitFor(() => expect(database.result.current).toBe(true));
  });

  it('stays unknown when the backend cannot be reached', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('down'));
    vi.stubGlobal('fetch', fetchMock);
    const thresholds = renderHook(() => useSiteThresholds());
    const database = renderHook(() => useDatabaseConnected());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(thresholds.result.current).toEqual({});
    expect(database.result.current).toBeNull();
  });

  it('samples a value on an interval and skips missing ones', () => {
    vi.useFakeTimers();
    const hook = renderHook(({ value }) => useRollingSample(value, 1000, 2), { initialProps: { value: null as number | null } });
    act(() => void vi.advanceTimersByTime(2000));
    expect(hook.result.current).toEqual([]);
    hook.rerender({ value: 5 });
    act(() => void vi.advanceTimersByTime(3000));
    expect(hook.result.current).toEqual([5, 5]);
  });
});

describe('alert workflow', () => {
  const first = makeAlert({ id: 1, pole_id: 1, status: 'UNRESOLVED' });
  const second = makeAlert({ id: 2, pole_id: 2, status: 'UNRESOLVED' });

  const mount = async (routes: Parameters<typeof stubFetch>[0] = {}) => {
    const fetchMock = stubFetch({ '/api/alerts?limit': { alerts: [first, second] }, ...routes });
    const hook = renderHook(() => useAlerts());
    await waitFor(() => expect(hook.result.current.alerts).toHaveLength(2));
    return { hook, fetchMock };
  };

  it('assigns, updates and resolves alerts', async () => {
    const reply = (id: number, status: string) => ({ status: 'success', alert: { id, status } });
    const { hook } = await mount({
      '/assign': reply(1, 'ASSIGNED'),
      '/status': reply(1, 'IN_PROGRESS'),
      '/api/alerts/1/resolve': reply(1, 'RESOLVED'),
      '/resolve-multiple': { status: 'success', resolved_alerts: [{ ...second, status: 'RESOLVED' }] },
      '/resolve-all': { status: 'success' }
    });
    await act(() => hook.result.current.assignAlert(1, 'Crew'));
    expect(hook.result.current.alerts[0].status).toBe('ASSIGNED');
    await act(() => hook.result.current.updateAlertStatus(1, 'IN_PROGRESS'));
    expect(hook.result.current.alerts[0].status).toBe('IN_PROGRESS');
    await act(() => hook.result.current.resolveAlert(1));
    expect(hook.result.current.unresolvedCount).toBe(1);
    await act(() => hook.result.current.resolveSelectedAlerts([]));
    await act(() => hook.result.current.resolveSelectedAlerts([2]));
    expect(hook.result.current.resolvedAlerts).toHaveLength(2);
    await act(() => hook.result.current.resolveAllAlerts(1));
    await act(() => hook.result.current.resolveAllAlerts());
    expect(hook.result.current.unresolvedCount).toBe(0);
  });

  it('follows live alert events', async () => {
    const { hook } = await mount();
    const send = (event: Parameters<typeof hook.result.current.handleWsAlertEvent>[0]) =>
      act(() => hook.result.current.handleWsAlertEvent(event));
    send({});
    send({ type: 'NEW_ALERT', alert: makeAlert({ id: 3, pole_id: 2 }) });
    send({ type: 'NEW_ALERT', alert: makeAlert({ id: 3, pole_id: 2 }) });
    expect(hook.result.current.alerts).toHaveLength(3);
    send({ type: 'ALERT_UPDATED', alert: { ...first, status: 'ASSIGNED' } });
    send({ type: 'ALL_ALERTS_RESOLVED', pole_id: 2 });
    expect(hook.result.current.unresolvedCount).toBe(1);
    send({ type: 'ALL_ALERTS_RESOLVED' });
    send({ type: 'ALERTS_CLEARED' });
    expect(hook.result.current.alerts).toHaveLength(0);
    send({ type: 'STREAM_CHANGED' });
    await waitFor(() => expect(hook.result.current.alerts).toHaveLength(2));
  });

  it('keeps the list when a request fails', async () => {
    const { hook } = await mount();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await act(async () => {
      await hook.result.current.fetchAlerts();
      await hook.result.current.assignAlert(1, 'x');
      await hook.result.current.updateAlertStatus(1, 'ASSIGNED');
      await hook.result.current.resolveAlert(1);
      await hook.result.current.resolveSelectedAlerts([1]);
      await hook.result.current.resolveAllAlerts();
    });
    expect(error).toHaveBeenCalledTimes(5);
    expect(hook.result.current.unresolvedCount).toBe(2);
  });
});

describe('siren', () => {
  it('repeats until stopped and stays silent when muted', () => {
    vi.useFakeTimers();
    const param = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() };
    const node = () => ({ connect: vi.fn(), start: vi.fn(), stop: vi.fn(), type: '', frequency: param, detune: param, gain: param });
    const createOscillator = vi.fn(node);
    const resume = vi.fn();
    vi.stubGlobal(
      'AudioContext',
      class {
        state = 'suspended';
        currentTime = 0;
        destination = {};
        resume = resume;
        createOscillator = createOscillator;
        createGain = node;
        createBiquadFilter = node;
      }
    );
    const loud = renderHook(() => useEmergencyAudio(false));
    act(() => loud.result.current.startAlarm());
    act(() => void vi.advanceTimersByTime(1100));
    expect(createOscillator).toHaveBeenCalledTimes(4);
    expect(resume).toHaveBeenCalled();
    act(() => loud.result.current.stopAlarm());
    act(() => void vi.advanceTimersByTime(3000));
    expect(createOscillator).toHaveBeenCalledTimes(4);
    const muted = renderHook(() => useEmergencyAudio(true));
    act(() => muted.result.current.startAlarm());
    expect(createOscillator).toHaveBeenCalledTimes(4);
  });
});
