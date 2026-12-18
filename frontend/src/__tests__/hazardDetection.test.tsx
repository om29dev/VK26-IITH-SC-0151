import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useHazardDetection } from '../hooks/useHazardDetection';
import type { TelemetryPacket } from '../types/telemetry';

const makePacket = (overrides: Partial<TelemetryPacket>): TelemetryPacket => ({
  seq: 1,
  timestamp: Math.floor(Date.now() / 1000),
  pole_id: 1,
  status: 'NORMAL',
  is_upright: true,
  voltage: 0.5,
  water_depth: 10,
  ...overrides,
});

describe('useHazardDetection', () => {
  it('flags voltage, tilt and ML anomalies', () => {
    const p1 = makePacket({ pole_id: 1, voltage: 8.5 });
    const p2 = makePacket({ pole_id: 2, voltage: 0.2, is_upright: false, is_ml_anomaly: true });
    const p3 = makePacket({ pole_id: 3, voltage: null });

    const { result } = renderHook(() => useHazardDetection({ 1: p1, 2: p2, 3: p3 }, [1, 2, 3]));

    expect(result.current.isVoltageEmergency).toBe(true);
    expect(result.current.voltageHazardPoles).toEqual([1]);
    expect(result.current.downPoles).toEqual([2]);
    expect(result.current.mlAnomalyPoles).toEqual([2]);
    expect(result.current.offlinePoles).toEqual([]);
  });

  it('applies the same voltage limit to every pole', () => {
    const p1 = makePacket({ pole_id: 1, voltage: 0.2 });
    const p2 = makePacket({ pole_id: 2, voltage: 230.1 });
    const { result } = renderHook(() => useHazardDetection({ 1: p1, 2: p2 }, [1, 2]));

    expect(result.current.voltageHazardPoles).toEqual([2]);
  });

  it('reports any number of nodes for tilt switch breaches', () => {
    const uids = [1, 2, 3, 4, 5, 6, 7, 8];
    const latest = Object.fromEntries(uids.map((uid) => [uid, makePacket({ pole_id: uid, is_upright: uid === 7 ? false : true })]));

    const { result } = renderHook(() => useHazardDetection(latest, uids));

    expect(result.current.downPoles).toEqual([7]);
    expect(result.current.offlinePoles).toEqual([]);
  });

  it('marks stale packets (>7s) as offline and excludes them from live hazards', () => {
    const stale = makePacket({
      pole_id: 1,
      timestamp: Math.floor(Date.now() / 1000) - 20,
      voltage: 12.0,
    });

    const { result } = renderHook(() => useHazardDetection({ 1: stale }, [1, 2, 3]));

    expect(result.current.offlinePoles).toEqual([1, 2, 3]);
    expect(result.current.isVoltageEmergency).toBe(false);
  });
});
