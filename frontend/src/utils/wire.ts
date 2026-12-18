/** Turns the backend's versioned telemetry document into the shape the views use. */
import type { SensorPoint, TelemetryPacket, WebSocketFloodForecast } from '../types/telemetry';

export interface WireReading {
  value: number | boolean | null;
  unit: string | null;
  status: 'CONNECTED' | 'NOT_CONNECTED';
}

export interface WireGatewayHealth {
  is_heartbeat?: boolean;
  uptime_s?: number | null;
  mesh_nodes?: number | null;
  all_online?: boolean | null;
}

export interface WireTelemetry {
  schema_version: number;
  type: 'telemetry';
  node: { id: number; uid: number; name: string; network: number; role: string; hardware_id: string | null };
  sequence: number;
  recorded_at: string;
  stored_at?: string | null;
  source: string;
  status: string;
  sensors: Record<string, WireReading>;
  analysis: {
    anomaly_score: number | null;
    is_anomaly: boolean;
    electrocution_risk_index?: number | null;
    fire_combustion_index?: number | null;
  };
  forecast?: WebSocketFloodForecast;
  gateway?: WireGatewayHealth;
  device_alert?: {
    active?: boolean | null;
    code?: number | null;
    text?: string | null;
    muted?: boolean | null;
  };
}

export const isTelemetry = (message: unknown): message is WireTelemetry =>
  typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'telemetry';

export function fromWire(doc: WireTelemetry): TelemetryPacket {
  const read = (name: string): number | null => {
    const value = doc.sensors[name]?.value;
    return typeof value === 'number' ? value : null;
  };
  const tiltedValue = doc.sensors.tilted?.value;
  const upright = typeof tiltedValue === 'boolean' ? !tiltedValue : null;

  const sensors: Record<string, SensorPoint> = {};
  for (const [name, reading] of Object.entries(doc.sensors)) {
    if (name === 'tilted') continue;
    sensors[name] = { val: read(name), status: reading.status, unit: reading.unit ?? '' };
  }
  sensors.tilt = {
    val: upright === null ? null : upright ? 1 : 0,
    status: doc.sensors.tilted?.status ?? 'NOT_CONNECTED',
    is_upright: upright
  };

  return {
    seq: doc.sequence,
    timestamp: Date.parse(doc.recorded_at) / 1000,
    created_at: doc.stored_at ?? null,
    pole_id: doc.node.uid,
    mesh_node_id: doc.node.hardware_id,
    is_upright: upright,
    water_depth: read('water_depth'),
    distance: read('distance'),
    rise_rate: read('rise_rate'),
    us_quality: read('us_quality'),
    voltage: read('voltage'),
    temperature: read('temperature'),
    humidity: read('humidity'),
    current_a: read('current_a'),
    power: read('power'),
    energy: read('energy'),
    frequency: read('frequency'),
    pf: read('pf'),
    mq2: read('mq2'),
    mq7: read('mq7'),
    mq135: read('mq135'),
    mq136: read('mq136'),
    accel_x: read('accel_x'),
    accel_y: read('accel_y'),
    accel_z: read('accel_z'),
    gyro_x: read('gyro_x'),
    gyro_y: read('gyro_y'),
    gyro_z: read('gyro_z'),
    pitch: read('pitch'),
    roll: read('roll'),
    tilt_angle: read('tilt_angle'),
    mpu_temperature: read('mpu_temperature'),
    spikes_rejected: read('spikes_rejected'),
    battery_pct: read('battery_pct'),
    battery_v: read('battery_v'),
    uptime_s: doc.gateway?.uptime_s ?? null,
    mesh_nodes: doc.gateway?.mesh_nodes ?? null,
    all_online: doc.gateway?.all_online ?? null,
    alert: doc.device_alert?.active ?? null,
    alert_code: doc.device_alert?.code ?? null,
    alert_text: doc.device_alert?.text ?? null,
    muted: doc.device_alert?.muted ?? null,
    is_gateway_heartbeat: doc.gateway?.is_heartbeat ?? false,
    anomaly_score: doc.analysis.anomaly_score,
    is_ml_anomaly: doc.analysis.is_anomaly,
    electrocution_risk_index: doc.analysis.electrocution_risk_index ?? undefined,
    fire_combustion_index: doc.analysis.fire_combustion_index ?? null,
    flood_forecast: doc.forecast,
    sensors,
    status: doc.status,
    source: doc.source
  };
}

/** Accepts a REST `data` array and drops anything that is not a telemetry document. */
export const fromWireList = (rows: unknown): TelemetryPacket[] =>
  Array.isArray(rows) ? rows.filter(isTelemetry).map(fromWire) : [];
