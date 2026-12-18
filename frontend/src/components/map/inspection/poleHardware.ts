import type { TelemetryPacket } from '../../../types/telemetry';
import type { NodeInfo, SensorKind } from '../../../state/nodes';

/** What is fitted on a node, taken from the sensors ticked for it in Site Setup. */
export type ModuleKind = 'mcu' | 'ultrasonic' | 'voltage' | 'tilt' | 'battery' | 'usb' | 'environment' | 'gas' | 'electrical' | 'imu';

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
  battery: { id: 'lipo', kind: 'battery', part: 'LiPo 3.7V', purpose: 'Battery voltage & charge', sensorKeys: ['battery_pct', 'battery_v'] },
  dht11: { id: 'dht11', kind: 'environment', part: 'DHT11', purpose: 'Temperature and relative humidity', sensorKeys: ['temperature', 'humidity'] },
  mq2: { id: 'mq2', kind: 'gas', part: 'MQ-2', purpose: 'Combustible gas and smoke', sensorKeys: ['mq2'] },
  mq7: { id: 'mq7', kind: 'gas', part: 'MQ-7', purpose: 'Carbon monoxide', sensorKeys: ['mq7'] },
  mq135: { id: 'mq135', kind: 'gas', part: 'MQ-135', purpose: 'Air quality', sensorKeys: ['mq135'] },
  mq136: { id: 'mq136', kind: 'gas', part: 'MQ-136', purpose: 'Hydrogen sulfide', sensorKeys: ['mq136'] },
  pzem: { id: 'pzem', kind: 'electrical', part: 'PZEM-004T', purpose: 'Electrical power metering', sensorKeys: ['current_a', 'power', 'energy', 'frequency', 'pf'] },
  imu: { id: 'imu', kind: 'imu', part: 'MPU6050', purpose: 'Six-axis motion and tilt angle', sensorKeys: ['tilt_angle', 'accel_x', 'accel_y', 'accel_z', 'gyro_x', 'gyro_y', 'gyro_z'] }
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
  not_connected: 'Not Connected',
  not_reported: 'Fitted, not in dashboard data',
  no_data: 'No packets received'
};

/** Reading of a numeric schema field, or null when the sensor is absent. */
export const reading = (
  pkt: TelemetryPacket | null,
  key: 'voltage' | 'water_depth' | 'distance' | 'rise_rate' | 'us_quality' | 'battery_pct' | 'battery_v'
    | 'temperature' | 'humidity' | 'mq2' | 'mq7' | 'mq135' | 'mq136' | 'current_a' | 'power' | 'energy'
    | 'frequency' | 'pf' | 'tilt_angle' | 'pitch' | 'roll' | 'accel_x' | 'accel_y' | 'accel_z'
    | 'gyro_x' | 'gyro_y' | 'gyro_z' | 'mpu_temperature'
): number | null => {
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
    case 'environment': {
      const temperature = reading(pkt, 'temperature');
      const humidity = reading(pkt, 'humidity');
      if (temperature === null && humidity === null) return null;
      return `${temperature === null ? 'Not Connected' : `${temperature.toFixed(1)}°C`} / ${humidity === null ? 'Not Connected' : `${humidity.toFixed(0)}%`}`;
    }
    case 'gas': {
      const key = mod.sensorKeys[0] as 'mq2' | 'mq7' | 'mq135' | 'mq136';
      const value = reading(pkt, key);
      return value === null ? null : `${value.toFixed(1)} ppm`;
    }
    case 'electrical': {
      const current = reading(pkt, 'current_a');
      const power = reading(pkt, 'power');
      return current === null && power === null ? null : `${current === null ? 'Not Connected' : `${current.toFixed(2)} A`} / ${power === null ? 'Not Connected' : `${power.toFixed(1)} W`}`;
    }
    case 'imu': {
      const angle = reading(pkt, 'tilt_angle');
      return angle === null ? null : `${angle.toFixed(1)}°`;
    }
    default:
      return null;
  }
};
