import { describe, it, expect } from 'vitest';
import { CLEAR_HOLD_SEC, reduceEmergencies, type Emergencies } from '../hooks/useEmergencyAlarm';
import type { TelemetryPacket } from '../types/telemetry';

const packet = (timestamp: number, fields: Partial<TelemetryPacket> = {}) =>
  ({ pole_id: 1, timestamp, voltage: 0, is_upright: true, ...fields }) as TelemetryPacket;

const acknowledgeAll = (e: Emergencies): Emergencies =>
  Object.fromEntries(Object.entries(e).map(([k, v]) => [k, { ...v, acknowledged: true }]));

describe('reduceEmergencies', () => {
  it('raises voltage and tilt emergencies for any pole', () => {
    const state = reduceEmergencies({}, [null, packet(100, { pole_id: 2, voltage: 230 }), packet(100, { pole_id: 3, voltage: null, is_upright: false })], 100);
    expect(Object.keys(state).sort()).toEqual(['2:voltage', '3:tilt']);
  });

  it('keeps the alarm when the pole stops sending', () => {
    const live = packet(100, { voltage: 230 });
    let state = reduceEmergencies({}, [live, null, null], 100);
    state = reduceEmergencies(state, [live, null, null], 100 + 600);
    expect(state['1:voltage'].signalLost).toBe(true);
    expect(state['1:voltage'].acknowledged).toBe(false);
  });

  it('stays acknowledged while the same hazard continues', () => {
    let state = reduceEmergencies({}, [packet(100, { voltage: 230 }), null, null], 100);
    state = reduceEmergencies(acknowledgeAll(state), [packet(101, { voltage: 231 }), null, null], 101);
    expect(state['1:voltage'].acknowledged).toBe(true);
  });

  it('clears only after a sustained safe reading, then re-arms', () => {
    let state = reduceEmergencies({}, [packet(100, { voltage: 230 }), null, null], 100);
    state = reduceEmergencies(acknowledgeAll(state), [packet(101), null, null], 101);
    expect(state['1:voltage']).toBeDefined();

    const later = 101 + CLEAR_HOLD_SEC;
    state = reduceEmergencies(state, [packet(later), null, null], later);
    expect(state['1:voltage']).toBeUndefined();

    state = reduceEmergencies(state, [packet(later + 1, { voltage: 230 }), null, null], later + 1);
    expect(state['1:voltage'].acknowledged).toBe(false);
  });

  it('raises a tilt emergency from the tilt switch', () => {
    const state = reduceEmergencies({}, [packet(100, { pole_id: 9, is_upright: false })], 100);
    expect(Object.keys(state)).toEqual(['9:tilt']);
  });

  it('ignores water depth, which is a side alert', () => {
    expect(reduceEmergencies({}, [packet(100, { water_depth: 200 }), null, null], 100)).toEqual({});
  });
});
