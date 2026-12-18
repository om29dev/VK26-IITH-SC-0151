import { describe, expect, it } from 'vitest';
import { meshRoutes, type PoleGeoConfig } from '../constants/mapConfig';

// 0.001 degrees of latitude is about 111 m
const at = (id: number, lat: number): PoleGeoConfig => ({
  id, number: id, name: `Node ${id}`, role: '', network: 1, isGateway: id === 1, lat, lng: 0, coverageRadius: 170
});

describe('mesh routes', () => {
  it('hops through the nodes in between and reports the ones out of reach', () => {
    const { links, unreachable } = meshRoutes([at(1, 0), at(2, 0.001), at(3, 0.002), at(4, 0.01)]);
    expect(links.map((l) => [l.from.id, l.to.id])).toEqual([[2, 1], [3, 2]]);
    expect(links.every((l) => l.metres <= 170)).toBe(true);
    expect(unreachable.map((p) => p.id)).toEqual([4]);
  });
});
