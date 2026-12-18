import type { TelemetryPacket } from '../../../types/telemetry';
import type { NodeInfo, SensorKind } from '../../../state/nodes';

/** What is fitted on a node, taken from the sensors ticked for it in Site Setup. */
export type ModuleKind = 'mcu' | 'ultrasonic' | 'voltage' | 'tilt' | 'battery' | 'usb';

export interface HardwareModule {
  id: string;
  kind: ModuleKind;
  part: string;
  purpose: string;
  /** Telemetry sensors (unified schema keys) that prove this module is working. Empty: not carried in dashboard telemetry. */
  sensorKeys: string[];
}

export type ModuleState = 'live' | 'stale' | 'not_connected' | 'not_reported' | 'no_data';

const MCU = (purpose: string): HardwareModule => ({
  id: 'esp32',
  kind: 'mcu',
  part: 'ESP32-WROOM-32',
  purpose,
  sensorKeys: []
});

const SENSOR_MODULES: Record<SensorKind, HardwareModule> = {
  water_depth: { id: 'hcsr04', kind: 'ultrasonic', part: 'JSN-SR04T', purpose: 'Water depth & rise rate', sensorKeys: ['water_depth'] },
  voltage: { id: 'zmpt101b', kind: 'voltage', part: 'ZMPT101B', purpose: 'AC voltage leakage', sensorKeys: ['voltage'] },
  tilt_switch: { id: 'sw520d', kind: 'tilt', part: 'SW-520D', purpose: 'Pole structure switch', sensorKeys: ['tilt'] },
  battery: { id: 'lipo', kind: 'battery', part: 'LiPo 3.7V', purpose: 'Battery voltage & charge', sensorKeys: ['battery_pct', 'battery_v'] }
};

export const hardwareFor = (node: Pick<NodeInfo, 'role' | 'sensors'> | undefined): HardwareModule[] => {
  if (!node) return [MCU('painlessMesh node')];
  const gateway = node.role === 'gateway';
  return [
    MCU(gateway ? 'painlessMesh gateway' : 'painlessMesh relay'),
    ...node.sensors.filter((s) => s in SENSOR_MODULES).map((s) => SENSOR_MODULES[s]),
    ...(gateway ? [{ id: 'usb', kind: 'usb' as const, part: 'USB serial 115200', purpose: 'Link to the backend computer', sensorKeys: [] }] : [])
  ];
};

const sensorLive = (pkt: TelemetryPacket, key: string) => {
  const entry = pkt.sensors?.[key];
  return Boolean(entry && entry.status !== 'NOT_CONNECTED' && (entry.val !== null || entry.is_upright !== undefined));
};

/** Honest state for one module: only "live" when a fresh packet carries a connected reading for it. */
export const moduleState = (mod: HardwareModule, pkt: TelemetryPacket | null, online: boolean): ModuleState => {
  if (mod.kind === 'mcu' || mod.kind === 'usb') {
    if (!pkt && !online) return 'no_data';
    return online ? 'live' : 'stale';
  }
  if (mod.sensorKeys.length === 0) return 'not_reported';
  if (!pkt) return 'no_data';
  if (!mod.sensorKeys.some((k) => sensorLive(pkt, k))) return 'not_connected';
  return online ? 'live' : 'stale';
};

export const MODULE_STATE_LABEL: Record<ModuleState, string> = {
  live: 'Live',
  stale: 'Last value (stale)',
  not_connected: '0',
  not_reported: 'Fitted, not in dashboard data',
  no_data: 'No packets received'
};

/** Reading of a numeric schema field, or null when the sensor is absent. */
export const reading = (pkt: TelemetryPacket | null, key: 'voltage' | 'water_depth' | 'distance' | 'rise_rate' | 'us_quality' | 'battery_pct' | 'battery_v'): number | null => {
  if (!pkt) return null;
  const entry = pkt.sensors?.[key];
  if (entry && entry.status === 'NOT_CONNECTED') return null;
  const v = pkt[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

export const moduleReading = (mod: HardwareModule, pkt: TelemetryPacket | null): string | null => {
  switch (mod.kind) {
    case 'ultrasonic': {
      const v = reading(pkt, 'water_depth');
      return v === null ? null : `${v.toFixed(1)} cm`;
    }
    case 'voltage': {
      const v = reading(pkt, 'voltage');
      return v === null ? null : `${v.toFixed(1)} V`;
    }
    case 'tilt':
      if (!pkt || pkt.is_upright === null || pkt.is_upright === undefined) return null;
      return pkt.is_upright ? 'Upright' : 'Tilted';
    case 'battery': {
      const pct = reading(pkt, 'battery_pct');
      const v = reading(pkt, 'battery_v');
      if (pct === null && v === null) return null;
      return `${pct ?? 0}% (${(v ?? 0).toFixed(2)} V)`;
    }
    default:
      return null;
  }
};
