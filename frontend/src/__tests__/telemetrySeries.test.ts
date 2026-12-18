import { describe, it, expect } from 'vitest';
import { pairByTime, trimPerPole } from '../utils/telemetrySeries';
import type { TelemetryPacket } from '../types/telemetry';

const at = (pole_id: number, timestamp: number) => ({ pole_id, timestamp }) as TelemetryPacket;

describe('pairByTime', () => {
  it('pairs poles that report at slightly different instants', () => {
    const paired = pairByTime([at(1, 100.1), at(2, 100.4), at(3, 100.5), at(1, 106), at(2, 107)], 1, 2, 5);
    expect(paired).toHaveLength(2);
    expect(paired.every((s) => s.a && s.b)).toBe(true);
  });

  it('leaves a gap where one pole was silent', () => {
    const [sample] = pairByTime([at(1, 100)], 1, 2, 5);
    expect(sample.b).toBeNull();
  });
});

describe('trimPerPole', () => {
  it('limits each pole separately and keeps arrival order', () => {
    const trimmed = trimPerPole([at(2, 1), at(1, 2), at(1, 3), at(1, 4)], 2);
    expect(trimmed.map((p) => p.timestamp)).toEqual([1, 3, 4]);
  });
});
