/**
 * The site layout as the dashboard knows it. One store, so every page sees the
 * same nodes and an edit in Site Setup shows up everywhere at once.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { apiFetch } from '../api/client';

export type SensorKind =
  | 'water_depth'
  | 'voltage'
  | 'tilt_switch'
  | 'battery'
  | 'dht11'
  | 'mq2'
  | 'mq7'
  | 'mq135'
  | 'mq136'
  | 'pzem'
  | 'imu';

export const SENSOR_LABELS: Record<SensorKind, string> = {
  water_depth: 'Water depth & rise rate (ultrasonic)',
  voltage: 'AC voltage sensor',
  tilt_switch: 'Pole structure (tilt switch)',
  battery: 'Battery monitor',
  dht11: 'Temperature and humidity',
  mq2: 'Combustible gas and smoke',
  mq7: 'Carbon monoxide',
  mq135: 'Air quality',
  mq136: 'Hydrogen sulfide',
  pzem: 'Electrical power meter',
  imu: 'Six-axis motion and tilt angle'
};

export interface NodeInfo {
  /** Permanent key that telemetry and alerts are stored under */
  uid: number;
  /** The unique number people see and can edit */
  number: number;
  name: string;
  network: number;
  role: 'gateway' | 'relay';
  lat: number | null;
  lng: number | null;
  radius: number;
  sensors: SensorKind[];
  hardware_id: string | null;
  placed: boolean;
}

export type PlacedNode = NodeInfo & { lat: number; lng: number };

export interface NetworkInfo {
  number: number;
  name: string;
  serial_port: string | null;
}

export interface Layout {
  nodes: NodeInfo[];
  networks: NetworkInfo[];
}

const EMPTY: Layout = { nodes: [], networks: [] };

let layout: Layout = EMPTY;
const listeners = new Set<() => void>();

export const getLayout = (): Layout => layout;

export function setLayout(next: Partial<Layout> | null | undefined) {
  if (!next || !Array.isArray(next.nodes)) return;
  layout = {
    nodes: [...next.nodes].sort((a, b) => a.number - b.number),
    networks: next.networks ?? []
  };
  listeners.forEach((notify) => notify());
}

export const resetLayout = () => {
  layout = EMPTY;
  listeners.forEach((notify) => notify());
};

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};

export const useLayout = (): Layout => useSyncExternalStore(subscribe, getLayout, getLayout);

export const useNodes = (): NodeInfo[] => useLayout().nodes;

export const isPlaced = (node: NodeInfo): node is PlacedNode => node.lat !== null && node.lng !== null;

export const usePlacedNodes = (): PlacedNode[] => {
  const nodes = useNodes();
  return useMemo(() => nodes.filter(isPlaced), [nodes]);
};

export const getNode = (uid: number): NodeInfo | undefined => layout.nodes.find((n) => n.uid === uid);

export const nodeNumber = (uid: number): number => getNode(uid)?.number ?? uid;

export const nodeLabel = (uid: number): string => `Node ${nodeNumber(uid)}`;

export const roleLabel = (node: Pick<NodeInfo, 'role' | 'network'>): string =>
  node.role === 'gateway' ? `Gateway, network ${node.network}` : `Relay, network ${node.network}`;

export async function fetchLayout(): Promise<void> {
  try {
    const res = await apiFetch(`/api/nodes`);
    if (res.ok) setLayout(await res.json());
  } catch (err) {
    console.warn('Could not load the site layout', err);
  }
}

/** Sends a layout change and applies the returned layout. Resolves to an error message, or null. */
export async function changeLayout(path: string, method: string, body?: unknown): Promise<string | null> {
  try {
    const res = await apiFetch(`${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const json = await res.json();
    if (!res.ok) return typeof json.detail === 'string' ? json.detail : 'That change was rejected.';
    setLayout(json);
    return null;
  } catch {
    return 'The backend is not reachable.';
  }
}

/** "Node 4", or "Node 4, Bridge" once it has been given a name of its own. */
export const nodeTitle = (node: Pick<NodeInfo, 'number' | 'name'>): string =>
  node.name === `Node ${node.number}` ? node.name : `Node ${node.number}, ${node.name}`;
