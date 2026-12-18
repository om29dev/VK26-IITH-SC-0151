import { useMemo } from 'react';
import { nodeTitle, roleLabel, usePlacedNodes, type PlacedNode } from '../state/nodes';

/** A placed node as the maps and the 3D view draw it. */
export interface PoleGeoConfig {
  /** The node's permanent key (uid) */
  id: number;
  /** The number people know it by */
  number: number;
  name: string;
  role: string;
  network: number;
  isGateway: boolean;
  lat: number;
  lng: number;
  coverageRadius: number; // in meters
}

const NETWORK_COLOURS = ['#2563eb', '#7c3aed', '#0d9488', '#c2410c', '#be185d', '#4d7c0f'];

export const networkColour = (network: number) => NETWORK_COLOURS[(Math.max(network, 1) - 1) % NETWORK_COLOURS.length];

export const toGeo = (node: PlacedNode): PoleGeoConfig => ({
  id: node.uid,
  number: node.number,
  name: nodeTitle(node),
  role: roleLabel(node),
  network: node.network,
  isGateway: node.role === 'gateway',
  lat: node.lat,
  lng: node.lng,
  coverageRadius: node.radius
});

/** How far one node's radio reaches. The backend enforces the same limit. */
export const MAX_RANGE_M = 170;

export const distanceMetres = (a: PoleGeoConfig, b: PoleGeoConfig) => {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};

export interface MeshLink {
  from: PoleGeoConfig;
  /** The next hop towards the gateway */
  to: PoleGeoConfig;
  metres: number;
}

/**
 * Likely mesh routes, worked out from the placed positions: fewest hops to the
 * gateway, then the shortest hop. Nodes with no route are listed as out of reach.
 */
export function meshRoutes(poles: PoleGeoConfig[]) {
  const links: MeshLink[] = [];
  const unreachable: PoleGeoConfig[] = [];
  for (const gateway of poles.filter((p) => p.isGateway)) {
    let waiting = poles.filter((p) => p.network === gateway.network && p.id !== gateway.id);
    let frontier = [gateway];
    while (frontier.length && waiting.length) {
      const reached: MeshLink[] = [];
      for (const from of waiting) {
        let best: MeshLink | null = null;
        for (const to of frontier) {
          const metres = distanceMetres(from, to);
          if (metres <= Math.min(from.coverageRadius, to.coverageRadius) && (!best || metres < best.metres)) best = { from, to, metres };
        }
        if (best) reached.push(best);
      }
      links.push(...reached);
      frontier = reached.map((l) => l.from);
      waiting = waiting.filter((p) => !frontier.includes(p));
    }
    unreachable.push(...waiting);
  }
  return { links, unreachable };
}

export function useGeoNodes(): PoleGeoConfig[] {
  const placed = usePlacedNodes();
  return useMemo(() => placed.map(toGeo), [placed]);
}
