/**
 * In-browser simulation backend for the public GitHub Pages demo.
 *
 * This module is only loaded when VITE_SIMULATION_MODE is "true". It stands in
 * for the FastAPI backend, PostgreSQL store and ESP32 mesh: six selectable
 * hazard scenarios drive three virtual poles, emit normalized telemetry
 * packets, keep a short history and raise persistent alerts. Nothing here is
 * imported by the production dashboard bundle unless simulation mode is on.
 */
import type { PersistentAlert, TelemetryPacket, WebSocketFloodForecast } from '../types/telemetry';
import type { Layout, NetworkInfo, NodeInfo, SensorKind } from '../state/nodes';
import { fromWire, type WireReading, type WireTelemetry } from '../utils/wire';

export type SimulationScenario =
  | 'normal'
  | 'water_electrification'
  | 'thermal_fire'
  | 'severe_flood'
  | 'structural_tilt'
  | 'toxic_gas';

export interface SimulationScenarioInfo {
  id: SimulationScenario;
  label: string;
  description: string;
  color: string;
  tone: 'normal' | 'critical' | 'fire' | 'flood' | 'tilt' | 'gas';
  /** Pole whose telemetry carries the scenario, opened automatically on selection */
  poleId: number;
}

/** Order matches the scenario picker in the demo banner. */
export const SIMULATION_SCENARIOS: SimulationScenarioInfo[] = [
  {
    id: 'normal',
    label: 'Normal Mesh Baseline',
    description: 'All 3 poles upright, safe 0.1V water probe, 27\u00b0C, safe water & gas levels',
    color: '#22c55e',
    tone: 'normal',
    poleId: 1
  },
  {
    id: 'water_electrification',
    label: 'Water Electrification',
    description: 'Pole 1 detects voltage leak (12.4V) in submerged water probe',
    color: '#ef4444',
    tone: 'critical',
    poleId: 1
  },
  {
    id: 'thermal_fire',
    label: 'Thermal Fire Outbreak',
    description: 'Pole 3 detects extreme temperature spike (68.5\u00b0C) & high combustion',
    color: '#f97316',
    tone: 'fire',
    poleId: 3
  },
  {
    id: 'severe_flood',
    label: 'Severe Flood Level',
    description: 'Pole 2 ultrasonic sensor reports water depth exceeding 118 cm',
    color: '#0ea5e9',
    tone: 'flood',
    poleId: 2
  },
  {
    id: 'structural_tilt',
    label: 'Structural Tilt / Fallen',
    description: 'Pole 2 tilt sensor trips upright=false (fallen/toppled pole)',
    color: '#eab308',
    tone: 'tilt',
    poleId: 2
  },
  {
    id: 'toxic_gas',
    label: 'Toxic Gas Spike',
    description: 'Pole 1 detects elevated CO (72 ppm) and hazardous pollutants',
    color: '#a855f7',
    tone: 'gas',
    poleId: 1
  }
];

export const scenarioInfo = (id: SimulationScenario): SimulationScenarioInfo =>
  SIMULATION_SCENARIOS.find((item) => item.id === id) ?? SIMULATION_SCENARIOS[0];

export interface SimulationState {
  running: boolean;
  scenario: SimulationScenario;
  tick: number;
}

export type SimulationAlertEvent =
  | { type: 'ALERTS_CLEARED' }
  | { type: 'NEW_ALERT'; alert: PersistentAlert }
  | { type: 'ALERT_UPDATED'; alert: PersistentAlert }
  | { type: 'ALL_ALERTS_RESOLVED'; pole_id?: number };

type PacketListener = (packets: TelemetryPacket[]) => void;
type StateListener = (state: SimulationState) => void;
type AlertListener = (event: SimulationAlertEvent) => void;

const TICK_MS = 1000;
const MAX_HISTORY_DOCS = 300;
const FLOOD_WARNING_CM = 15;

const ALL_SENSORS: SensorKind[] = [
  'water_depth',
  'voltage',
  'tilt_switch',
  'battery',
  'dht11',
  'mq2',
  'mq7',
  'mq135',
  'mq136',
  'pzem',
  'imu'
];

const NETWORKS: NetworkInfo[] = [{ number: 1, name: 'Mesh Alpha', serial_port: 'SIM-GW-01' }];

const BASE_NODES: NodeInfo[] = [
  {
    uid: 1,
    number: 1,
    name: 'Pole 1 - Main Junction',
    network: 1,
    role: 'relay',
    lat: 19.076,
    lng: 72.8777,
    radius: 170,
    sensors: [...ALL_SENSORS],
    hardware_id: 'SIM-NODE-01',
    placed: true
  },
  {
    uid: 2,
    number: 2,
    name: 'Pole 2 - Market Road',
    network: 1,
    role: 'relay',
    lat: 19.0772,
    lng: 72.8791,
    radius: 170,
    sensors: [...ALL_SENSORS],
    hardware_id: 'SIM-NODE-02',
    placed: true
  },
  {
    uid: 3,
    number: 3,
    name: 'Pole 3 - Substation Gate',
    network: 1,
    role: 'gateway',
    lat: 19.0751,
    lng: 72.8805,
    radius: 170,
    sensors: [...ALL_SENSORS],
    hardware_id: 'SIM-NODE-03',
    placed: true
  }
];

let layout: Layout = {
  networks: NETWORKS.map((network) => ({ ...network })),
  nodes: BASE_NODES.map((node) => ({ ...node, sensors: [...node.sensors] }))
};

let state: SimulationState = { running: false, scenario: 'normal', tick: 0 };
let timerId: number | null = null;
let historyDocs: WireTelemetry[] = [];
let latestDocsByNode = new Map<number, WireTelemetry>();
let sequenceByNode = new Map<number, number>();
let alerts: PersistentAlert[] = [];
let nextAlertId = 1;
let defaultThresholdCm: number | null = FLOOD_WARNING_CM;
let poleThresholdsCm: Record<number, number | null> = {};

const stateListeners = new Set<StateListener>();
const packetListeners = new Set<PacketListener>();
const alertListeners = new Set<AlertListener>();

/* ------------------------------------------------------------- sensor model */

interface Sample {
  water_depth: number;
  distance: number;
  rise_rate: number;
  us_quality: number;
  voltage: number;
  current_a: number;
  power: number;
  energy: number;
  frequency: number;
  pf: number;
  temperature: number;
  humidity: number;
  mq2: number;
  mq7: number;
  mq135: number;
  mq136: number;
  is_upright: boolean;
  tilt_angle: number;
  pitch: number;
  roll: number;
  accel_x: number;
  accel_y: number;
  accel_z: number;
  gyro_x: number;
  gyro_y: number;
  gyro_z: number;
  mpu_temperature: number;
  battery_v: number;
  battery_pct: number;
  uptime_s: number;
  spikes_rejected: number;
  anomaly_score: number;
  is_ml_anomaly: boolean;
  electrocution_risk_index: number;
  fire_combustion_index: number;
  status: string;
}

const jitter = (amplitude: number) => (Math.random() - 0.5) * amplitude;
const round = (value: number, digits = 2) => Number(value.toFixed(digits));
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function baselineSample(tick: number): Sample {
  const waterDepth = clamp(0.1 + jitter(0.05), 0.02, 0.4);
  const voltage = clamp(0.1 + jitter(0.04), 0.02, 0.3);
  const currentA = clamp(0.42 + jitter(0.06), 0.1, 1.0);
  const tilt = clamp(1.2 + jitter(0.4), 0.1, 3);
  return {
    water_depth: round(waterDepth),
    distance: round(Math.max(0, 200 - waterDepth)),
    rise_rate: 0,
    us_quality: 98,
    voltage: round(voltage),
    current_a: round(currentA),
    power: round(voltage * currentA),
    energy: round(tick * 0.001, 3),
    frequency: round(50 + jitter(0.06)),
    pf: round(0.98 + jitter(0.01)),
    temperature: round(27 + jitter(0.6)),
    humidity: round(56 + jitter(2)),
    mq2: round(clamp(4 + jitter(1.5), 0, 20)),
    mq7: round(clamp(1.2 + jitter(0.5), 0, 4)),
    mq135: round(clamp(34 + jitter(4), 10, 60)),
    mq136: round(clamp(0.2 + jitter(0.1), 0, 1)),
    is_upright: true,
    tilt_angle: round(tilt),
    pitch: round(tilt * 0.72),
    roll: round(tilt * 0.3),
    accel_x: round(0.01 + jitter(0.01), 3),
    accel_y: round(0.01 + jitter(0.01), 3),
    accel_z: round(0.99 + jitter(0.01), 3),
    gyro_x: round(jitter(0.02), 3),
    gyro_y: round(jitter(0.02), 3),
    gyro_z: round(jitter(0.02), 3),
    mpu_temperature: round(28 + jitter(0.3)),
    battery_v: round(4.05 - tick * 0.0002, 2),
    battery_pct: clamp(Math.round(88 - tick * 0.02), 1, 100),
    uptime_s: 3600 + tick,
    spikes_rejected: 0,
    anomaly_score: round(0.07 + Math.random() * 0.03, 3),
    is_ml_anomaly: false,
    electrocution_risk_index: round(2 + Math.random() * 1.5, 1),
    fire_combustion_index: round(4 + Math.random() * 1.5, 1),
    status: 'NORMAL'
  };
}

function buildSample(uid: number, tick: number, scenario: SimulationScenario): Sample {
  const wave = (period: number, phase = 0) => Math.sin(tick * period + phase);
  const sample = baselineSample(tick);

  if (scenario === 'water_electrification' && uid === 1) {
    const voltage = 12.4 + wave(0.6) * 0.35 + jitter(0.12);
    const depth = Math.max(15.4, 18.2 + wave(0.45) * 0.6 + jitter(0.2));
    sample.voltage = round(voltage);
    sample.current_a = round(4.8 + wave(0.4) * 0.2 + jitter(0.1));
    sample.water_depth = round(depth);
    sample.distance = round(Math.max(0, 200 - depth));
    sample.rise_rate = 0.6;
    sample.us_quality = 95;
    sample.anomaly_score = round(0.91 + Math.random() * 0.03, 3);
    sample.is_ml_anomaly = true;
    sample.electrocution_risk_index = round(clamp(58 + voltage * 2.6 + depth * 0.35, 0, 100), 1);
    sample.status = 'CRITICAL';
  } else if (scenario === 'thermal_fire' && uid === 3) {
    sample.temperature = round(68.5 + wave(0.7) * 0.8 + jitter(0.35));
    sample.humidity = round(21 + jitter(1.5));
    sample.mq2 = round(420 + wave(0.5) * 18 + jitter(8));
    sample.mq7 = round(28 + wave(0.4) * 2 + jitter(1));
    sample.mq135 = round(230 + wave(0.3) * 12 + jitter(5));
    sample.fire_combustion_index = round(94 + wave(0.6) * 1.4, 1);
    sample.anomaly_score = round(0.93 + Math.random() * 0.03, 3);
    sample.is_ml_anomaly = true;
    sample.status = 'CRITICAL';
  } else if (scenario === 'severe_flood' && uid === 2) {
    const depth = Math.max(118.2, 118.4 + wave(0.5) * 0.9 + jitter(0.3));
    sample.water_depth = round(depth);
    sample.distance = round(Math.max(0, 200 - depth));
    sample.rise_rate = round(2.4 + jitter(0.2));
    sample.us_quality = 96;
    sample.anomaly_score = round(0.58 + Math.random() * 0.03, 3);
    sample.is_ml_anomaly = false;
    sample.status = 'WARNING';
  } else if (scenario === 'structural_tilt' && uid === 2) {
    const angle = clamp(24.5 + wave(0.4) * 1.1 + jitter(0.4), 16, 40);
    sample.is_upright = false;
    sample.tilt_angle = round(angle);
    sample.pitch = round(angle * 0.72);
    sample.roll = round(angle * 0.28);
    sample.accel_x = round(0.32 + jitter(0.03), 3);
    sample.accel_y = round(-0.18 + jitter(0.03), 3);
    sample.accel_z = round(0.91 + jitter(0.02), 3);
    sample.gyro_x = round(0.06 + jitter(0.02), 3);
    sample.gyro_y = round(jitter(0.04), 3);
    sample.gyro_z = round(jitter(0.04), 3);
    sample.anomaly_score = round(0.9 + Math.random() * 0.03, 3);
    sample.is_ml_anomaly = true;
    sample.status = 'CRITICAL';
  } else if (scenario === 'toxic_gas' && uid === 1) {
    sample.temperature = round(33 + jitter(0.5));
    sample.mq2 = round(48 + wave(0.5) * 3 + jitter(1.5));
    sample.mq7 = round(72 + wave(0.6) * 3 + jitter(1.2));
    sample.mq135 = round(240 + wave(0.35) * 10 + jitter(4));
    sample.mq136 = round(19 + wave(0.45) * 1 + jitter(0.5));
    sample.anomaly_score = round(0.9 + Math.random() * 0.03, 3);
    sample.is_ml_anomaly = true;
    sample.status = 'CRITICAL';
  }

  sample.power = round(sample.voltage * sample.current_a);
  return sample;
}

function buildForecast(sample: Sample, scenario: SimulationScenario, uid: number): WebSocketFloodForecast {
  const flood = scenario === 'severe_flood' && uid === 2;
  const rise = flood ? sample.rise_rate : 0;
  const current = sample.water_depth;
  return {
    status: 'MODEL_READY',
    model_version: 'demo-forecast-1.0',
    generated_at: new Date().toISOString(),
    current_depth_cm: round(current, 1),
    rise_rate_cm_per_minute: round(rise, 2),
    observed_buckets: 60,
    required_buckets: 12,
    status_detail: 'Simulated depth forecast from the demo mesh feed',
    out_of_domain_reasons: [],
    horizons: {
      '5': round(current + rise * 5, 1),
      '10': round(current + rise * 10, 1),
      '15': round(current + rise * 15, 1)
    }
  };
}

function sensorReading(value: number | boolean, unit: string): WireReading {
  return { value, unit, status: 'CONNECTED' };
}

function toWireDoc(node: NodeInfo, sample: Sample, scenario: SimulationScenario): WireTelemetry {
  const seq = (sequenceByNode.get(node.uid) ?? 0) + 1;
  sequenceByNode.set(node.uid, seq);
  const timestampSec = Date.now() / 1000;
  const iso = new Date(timestampSec * 1000).toISOString();
  const forecast = buildForecast(sample, scenario, node.uid);
  const alertActive = sample.status !== 'NORMAL';
  const alertText = alertActive ? `${sample.status}: simulated ${scenario.replace(/_/g, ' ')}` : null;

  return {
    schema_version: 1,
    type: 'telemetry',
    node: {
      id: node.uid,
      uid: node.uid,
      name: node.name,
      network: node.network,
      role: node.role,
      hardware_id: node.hardware_id
    },
    sequence: seq,
    recorded_at: iso,
    stored_at: iso,
    source: 'serial',
    status: sample.status,
    sensors: {
      water_depth: sensorReading(sample.water_depth, 'cm'),
      distance: sensorReading(sample.distance, 'cm'),
      rise_rate: sensorReading(sample.rise_rate, 'cm/min'),
      us_quality: sensorReading(sample.us_quality, '%'),
      voltage: sensorReading(sample.voltage, 'V'),
      current_a: sensorReading(sample.current_a, 'A'),
      power: sensorReading(sample.power, 'W'),
      energy: sensorReading(sample.energy, 'kWh'),
      frequency: sensorReading(sample.frequency, 'Hz'),
      pf: sensorReading(sample.pf, ''),
      temperature: sensorReading(sample.temperature, 'C'),
      humidity: sensorReading(sample.humidity, '%'),
      mq2: sensorReading(sample.mq2, 'ppm'),
      mq7: sensorReading(sample.mq7, 'ppm'),
      mq135: sensorReading(sample.mq135, 'ppm'),
      mq136: sensorReading(sample.mq136, 'ppm'),
      tilted: sensorReading(!sample.is_upright, ''),
      tilt_angle: sensorReading(sample.tilt_angle, 'deg'),
      pitch: sensorReading(sample.pitch, 'deg'),
      roll: sensorReading(sample.roll, 'deg'),
      accel_x: sensorReading(sample.accel_x, 'g'),
      accel_y: sensorReading(sample.accel_y, 'g'),
      accel_z: sensorReading(sample.accel_z, 'g'),
      gyro_x: sensorReading(sample.gyro_x, 'dps'),
      gyro_y: sensorReading(sample.gyro_y, 'dps'),
      gyro_z: sensorReading(sample.gyro_z, 'dps'),
      mpu_temperature: sensorReading(sample.mpu_temperature, 'C'),
      spikes_rejected: sensorReading(sample.spikes_rejected, ''),
      battery_v: sensorReading(sample.battery_v, 'V'),
      battery_pct: sensorReading(sample.battery_pct, '%')
    },
    analysis: {
      anomaly_score: sample.anomaly_score,
      is_anomaly: sample.is_ml_anomaly,
      electrocution_risk_index: sample.electrocution_risk_index,
      fire_combustion_index: sample.fire_combustion_index
    },
    forecast,
    gateway: {
      is_heartbeat: false,
      uptime_s: sample.uptime_s,
      mesh_nodes: layout.nodes.filter((n) => n.network === node.network).length,
      all_online: true
    },
    device_alert: {
      active: alertActive,
      code: alertActive ? 1 : 0,
      text: alertText,
      muted: false
    }
  };
}

/* ------------------------------------------------------------------ alerts */

interface AlertSeed {
  pole_id: number;
  alert_type: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  description: string;
  trigger_value: number | null;
  unit: string;
}

function alertSeedsFor(scenario: SimulationScenario): AlertSeed[] {
  switch (scenario) {
    case 'water_electrification':
      return [
        {
          pole_id: 1,
          alert_type: 'voltage_leak',
          severity: 'critical',
          title: 'Voltage leak in submerged probe',
          description: 'Live voltage detected in standing water around Pole 1. Keep people clear and isolate power.',
          trigger_value: 12.4,
          unit: 'V'
        }
      ];
    case 'thermal_fire':
      return [
        {
          pole_id: 3,
          alert_type: 'fire_outbreak',
          severity: 'critical',
          title: 'Thermal fire outbreak',
          description: 'Temperature spike and high combustion index indicate a fire at this node.',
          trigger_value: 68.5,
          unit: 'C'
        }
      ];
    case 'severe_flood':
      return [
        {
          pole_id: 2,
          alert_type: 'flood_warning',
          severity: 'warning',
          title: 'Water depth above warning threshold',
          description: 'Ultrasonic sensor reports water depth above 118 cm. Monitor the forecast and prepare to isolate power.',
          trigger_value: 118.4,
          unit: 'cm'
        }
      ];
    case 'structural_tilt':
      return [
        {
          pole_id: 2,
          alert_type: 'pole_tilt',
          severity: 'critical',
          title: 'Pole tilt detected',
          description: 'Tilt switch tripped and tilt angle exceeded 15 degrees. Treat the pole as fallen.',
          trigger_value: 24.5,
          unit: 'deg'
        }
      ];
    case 'toxic_gas':
      return [
        {
          pole_id: 1,
          alert_type: 'toxic_gas',
          severity: 'critical',
          title: 'Toxic gas spike',
          description: 'Carbon monoxide and hazardous gas readings exceed safe limits.',
          trigger_value: 72,
          unit: 'ppm'
        }
      ];
    default:
      return [];
  }
}

function notifyAlerts(event: SimulationAlertEvent) {
  for (const listener of alertListeners) listener(event);
}

function replaceAlerts(scenario: SimulationScenario) {
  alerts = [];
  notifyAlerts({ type: 'ALERTS_CLEARED' });
  const now = new Date().toISOString();
  for (const seed of alertSeedsFor(scenario)) {
    const alert: PersistentAlert = {
      id: nextAlertId++,
      ...seed,
      status: 'UNRESOLVED',
      assigned_to: null,
      assigned_at: null,
      notes: null,
      triggered_at: now,
      updated_at: now,
      resolved_at: null,
      resolved_by: null
    };
    alerts.push(alert);
    notifyAlerts({ type: 'NEW_ALERT', alert });
  }
}

/* ------------------------------------------------------- snapshot & ticking */

function buildSnapshot(scenario: SimulationScenario, tick: number): WireTelemetry[] {
  return layout.nodes.map((node) => {
    const sample = buildSample(node.uid, tick, scenario);
    const doc = toWireDoc(node, sample, scenario);
    latestDocsByNode.set(node.uid, doc);
    return doc;
  });
}

function publishSnapshot(scenario: SimulationScenario, tick: number, appendHistory: boolean) {
  const docs = buildSnapshot(scenario, tick);
  if (appendHistory) {
    historyDocs = [...historyDocs, ...docs].slice(-MAX_HISTORY_DOCS);
  } else {
    historyDocs = docs.slice(-MAX_HISTORY_DOCS);
  }
  const packets = docs.map(fromWire);
  for (const listener of packetListeners) listener(packets);
}

function notifyState() {
  for (const listener of stateListeners) listener({ ...state });
}

function stepSimulation() {
  state.tick += 1;
  publishSnapshot(state.scenario, state.tick, true);
  if (state.scenario !== 'normal' && alerts.length === 0) {
    // If every alert was resolved, a continuing hazard raises it again.
    replaceAlerts(state.scenario);
  }
  notifyState();
}

/* --------------------------------------------------------------- public API */

export function startSimulation() {
  if (state.running) return;
  state.running = true;
  if (timerId === null) {
    stepSimulation();
    timerId = window.setInterval(stepSimulation, TICK_MS);
  }
  notifyState();
}

export function pauseSimulation() {
  state.running = false;
  if (timerId !== null) {
    window.clearInterval(timerId);
    timerId = null;
  }
  notifyState();
}

export function toggleSimulation() {
  if (state.running) pauseSimulation();
  else startSimulation();
}

export function resetSimulation() {
  pauseSimulation();
  state.tick = 0;
  sequenceByNode = new Map();
  historyDocs = [];
  latestDocsByNode = new Map();
  replaceAlerts(state.scenario);
  publishSnapshot(state.scenario, 0, false);
  notifyState();
}

export function setSimulationScenario(scenario: SimulationScenario) {
  if (state.scenario === scenario) return;
  state.scenario = scenario;
  state.tick = 0;
  sequenceByNode = new Map();
  historyDocs = [];
  latestDocsByNode = new Map();
  replaceAlerts(scenario);
  // Seed one frame immediately so selecting a scenario repaints the dashboard
  // even while playback is paused.
  publishSnapshot(scenario, 0, false);
  notifyState();
}

export function getSimulationState(): SimulationState {
  return { ...state };
}

/** True only in the browser demo while playback is paused. */
export function isSimulationPaused(): boolean {
  return import.meta.env.VITE_SIMULATION_MODE === 'true' && !state.running;
}

export function subscribeSimulationState(listener: StateListener): () => void {
  stateListeners.add(listener);
  listener({ ...state });
  return () => {
    stateListeners.delete(listener);
  };
}

export function subscribeSimTelemetry(listener: PacketListener): () => void {
  packetListeners.add(listener);
  const latest = [...latestDocsByNode.values()].sort((a, b) => a.node.uid - b.node.uid).map(fromWire);
  if (latest.length > 0) listener(latest);
  return () => {
    packetListeners.delete(listener);
  };
}

export function subscribeSimAlerts(listener: AlertListener): () => void {
  alertListeners.add(listener);
  return () => {
    alertListeners.delete(listener);
  };
}

/** Raw wire documents for the REST-style endpoints. */
export function getSimulationHistory(): WireTelemetry[] {
  return historyDocs;
}

export function getSimulationAlerts(): PersistentAlert[] {
  return alerts;
}

/* ----------------------------------------------------------------- REST API */

type QueryValue = string | number | boolean | null | undefined;

export interface SimulatedApiOptions {
  method?: string;
  query?: Record<string, QueryValue>;
  json?: unknown;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function emptyResponse(status = 204): Response {
  return new Response(null, { status });
}

function queryValue(url: URL, options: SimulatedApiOptions, key: string): string | null {
  const fromOptions = options.query?.[key];
  if (fromOptions !== undefined && fromOptions !== null && fromOptions !== '') return String(fromOptions);
  return url.searchParams.get(key);
}

function numericQuery(url: URL, options: SimulatedApiOptions, key: string): number | null {
  const raw = queryValue(url, options, key);
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function methodOf(options: SimulatedApiOptions): string {
  return (options.method ?? 'GET').toUpperCase();
}

function applyAlertUpdate(alertId: number, patch: Partial<PersistentAlert>): PersistentAlert | null {
  const index = alerts.findIndex((item) => item.id === alertId);
  if (index < 0) return null;
  const updated = { ...alerts[index], ...patch, updated_at: new Date().toISOString() };
  alerts = alerts.map((item, i) => (i === index ? updated : item));
  notifyAlerts({ type: 'ALERT_UPDATED', alert: updated });
  return updated;
}

function filterHistory(url: URL, options: SimulatedApiOptions): WireTelemetry[] {
  let rows = historyDocs;
  const poleId = numericQuery(url, options, 'pole_id');
  if (poleId !== null) rows = rows.filter((doc) => doc.node.uid === poleId);
  const upright = queryValue(url, options, 'is_upright');
  if (upright === 'true') rows = rows.filter((doc) => doc.sensors.tilted?.value === false);
  if (upright === 'false') rows = rows.filter((doc) => doc.sensors.tilted?.value === true);
  const since = numericQuery(url, options, 'since_timestamp');
  if (since !== null) rows = rows.filter((doc) => Date.parse(doc.recorded_at) / 1000 >= since);
  const until = numericQuery(url, options, 'until_timestamp');
  if (until !== null) rows = rows.filter((doc) => Date.parse(doc.recorded_at) / 1000 <= until);
  const start = queryValue(url, options, 'start');
  if (start) rows = rows.filter((doc) => Date.parse(doc.recorded_at) >= Date.parse(start));
  const end = queryValue(url, options, 'end');
  if (end) rows = rows.filter((doc) => Date.parse(doc.recorded_at) <= Date.parse(end));
  return rows;
}

interface MetricStat {
  min: number | null;
  max: number | null;
  avg: number | null;
}

const SENSOR_STAT_KEYS = [
  'water_depth',
  'voltage',
  'temperature',
  'humidity',
  'current_a',
  'power',
  'energy',
  'frequency',
  'pf',
  'mq2',
  'mq7',
  'mq135',
  'mq136',
  'tilt_angle',
  'battery_pct',
  'us_quality'
] as const;

const statValue = (doc: WireTelemetry, key: string): number | null => {
  if (key === 'fire_combustion_index') {
    const value = doc.analysis.fire_combustion_index;
    return typeof value === 'number' ? value : null;
  }
  const value = doc.sensors[key]?.value;
  return typeof value === 'number' ? value : null;
};

function statFor(docs: WireTelemetry[], key: string): MetricStat {
  const values = docs.map((doc) => statValue(doc, key)).filter((value): value is number => value !== null);
  if (values.length === 0) return { min: null, max: null, avg: null };
  const sum = values.reduce((total, value) => total + value, 0);
  return {
    min: Number(Math.min(...values).toFixed(3)),
    max: Number(Math.max(...values).toFixed(3)),
    avg: Number((sum / values.length).toFixed(3))
  };
}

function filterAlerts(url: URL, options: SimulatedApiOptions): PersistentAlert[] {
  let rows = alerts;
  const poleFilter = numericQuery(url, options, 'pole_id') ?? numericQuery(url, options, 'node');
  if (poleFilter !== null) rows = rows.filter((alert) => alert.pole_id === poleFilter);
  const start = queryValue(url, options, 'start');
  if (start) rows = rows.filter((alert) => Date.parse(alert.triggered_at) >= Date.parse(start));
  const end = queryValue(url, options, 'end');
  if (end) rows = rows.filter((alert) => Date.parse(alert.triggered_at) <= Date.parse(end));
  return rows;
}

function buildStats(docs: WireTelemetry[]) {
  const poles: Record<number, Record<string, unknown>> = {};
  for (const node of layout.nodes) {
    const own = docs.filter((doc) => doc.node.uid === node.uid);
    const entry: Record<string, unknown> = {
      sample_count: own.length,
      tilt_incidents: own.filter((doc) => doc.sensors.tilted?.value === true).length,
      ml_anomalies: own.filter((doc) => doc.analysis.is_anomaly).length,
      max_anomaly_score: own.length
        ? Math.max(...own.map((doc) => doc.analysis.anomaly_score ?? 0))
        : null
    };
    for (const key of SENSOR_STAT_KEYS) entry[key] = statFor(own, key);
    entry.fire_combustion_index = statFor(own, 'fire_combustion_index');
    poles[node.uid] = entry;
  }
  return { poles, sample_count: docs.length };
}

const DEMO_USER = {
  id: 'demo-operator',
  cognito_sub: null,
  email: 'operator@niriksha.demo',
  display_name: 'Demo Operator',
  role: 'admin' as const,
  call_enabled: false,
  disabled: false,
  created_at: new Date().toISOString()
};

const DEMO_SESSION = {
  id: 'demo-session',
  user_agent: 'GitHub Pages browser preview',
  ip_address: null,
  created_at: new Date().toISOString(),
  last_seen_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 86400000).toISOString(),
  is_current: true
};

function updateLayoutNode(uid: number, patch: Partial<NodeInfo>): Layout {
  layout = {
    ...layout,
    nodes: layout.nodes.map((node) => (node.uid === uid ? { ...node, ...patch } : node))
  };
  return layout;
}

function handleLayoutMutation(pathname: string, method: string, body: Record<string, unknown> | null): Response | null {
  let match = pathname.match(/^\/api\/nodes\/(\d+)$/);
  if (match) {
    const uid = Number(match[1]);
    if (method === 'PATCH') {
      const patch: Partial<NodeInfo> = {};
      const allowed: Array<keyof NodeInfo> = ['number', 'name', 'network', 'role', 'lat', 'lng', 'radius', 'sensors', 'hardware_id', 'placed'];
      for (const key of allowed) {
        if (body && key in body) {
          const value = body[key];
          if (key === 'lat' || key === 'lng') {
            (patch as Record<string, unknown>)[key] = value === null ? null : Number(value);
          } else {
            (patch as Record<string, unknown>)[key] = value;
          }
        }
      }
      return jsonResponse(updateLayoutNode(uid, patch));
    }
    if (method === 'DELETE') {
      const nodes = layout.nodes.filter((node) => node.uid !== uid);
      layout = { ...layout, nodes };
      return jsonResponse(layout);
    }
  }

  match = pathname.match(/^\/api\/nodes\/(\d+)\/assign-device$/);
  if (match && method === 'POST') {
    return jsonResponse(updateLayoutNode(Number(match[1]), { hardware_id: `SIM-NODE-${String(body?.detected_uid ?? 'X')}` }));
  }

  if (pathname === '/api/nodes/add' && method === 'POST') {
    const count = Math.max(1, Math.min(20, Number(body?.count) || 1));
    const nextUid = Math.max(0, ...layout.nodes.map((node) => node.uid)) + 1;
    const network = body?.network === null || body?.network === undefined ? layout.networks[0]?.number ?? 1 : Number(body.network);
    const added: NodeInfo[] = Array.from({ length: count }, (_, i) => {
      const uid = nextUid + i;
      const number = Math.max(0, ...layout.nodes.map((node) => node.number)) + i + 1;
      return {
        uid,
        number,
        name: `Pole ${number}`,
        network,
        role: 'relay',
        lat: null,
        lng: null,
        radius: 170,
        sensors: [...ALL_SENSORS],
        hardware_id: null,
        placed: false
      };
    });
    layout = { ...layout, nodes: [...layout.nodes, ...added] };
    return jsonResponse(layout);
  }

  if (pathname === '/api/nodes' && method === 'POST') {
    const nextUid = Math.max(0, ...layout.nodes.map((node) => node.uid)) + 1;
    const number = Math.max(0, ...layout.nodes.map((node) => node.number)) + 1;
    const node: NodeInfo = {
      uid: nextUid,
      number,
      name: `Pole ${number}`,
      network: layout.networks[0]?.number ?? 1,
      role: 'relay',
      lat: null,
      lng: null,
      radius: 170,
      sensors: [...ALL_SENSORS],
      hardware_id: null,
      placed: false
    };
    layout = { ...layout, nodes: [...layout.nodes, node] };
    return jsonResponse(layout);
  }

  if (pathname === '/api/nodes/layout' && (method === 'PUT' || method === 'POST')) {
    const next = body as Partial<Layout> | null;
    if (next && Array.isArray(next.nodes)) {
      layout = {
        nodes: next.nodes,
        networks: Array.isArray(next.networks) ? next.networks : layout.networks
      };
      return jsonResponse(layout);
    }
    return jsonResponse(layout);
  }

  match = pathname.match(/^\/api\/networks\/(\d+)$/);
  if (match && method === 'PATCH') {
    const number = Number(match[1]);
    layout = {
      ...layout,
      networks: layout.networks.map((network) => (network.number === number ? { ...network, ...(body ?? {}) } : network))
    };
    return jsonResponse(layout);
  }

  return null;
}

export async function handleSimulatedApi(path: string, options: SimulatedApiOptions = {}): Promise<Response> {
  // Allow both "/api/x?a=1" and an options.query object, like apiFetch does.
  const url = new URL(path, 'https://demo.niriksha.local');
  const pathname = url.pathname;
  const method = methodOf(options);
  const body = (options.json ?? null) as Record<string, unknown> | null;

  if (pathname === '/api/health' && method === 'GET') {
    return jsonResponse({ status: 'ok', database: true, stream: 'serial', mode: 'simulation' });
  }

  if (pathname === '/api/telemetry/db-config') {
    if (method === 'GET') {
      return jsonResponse({ connected: true, host: 'demo-in-browser', port: 5432, user: 'demo', database: 'niriksha_demo' });
    }
    return jsonResponse({ status: 'success', connected: true, message: 'Demo mode keeps telemetry in browser memory.' });
  }

  if (pathname === '/api/nodes' && method === 'GET') {
    return jsonResponse({ nodes: layout.nodes, networks: layout.networks });
  }

  if (pathname === '/api/nodes/addresses' && method === 'GET') {
    return jsonResponse({
      addresses: Object.fromEntries(
        layout.nodes.map((node) => [
          node.uid,
          node.lat !== null && node.lng !== null
            ? `${node.name}, ${node.lat.toFixed(4)}, ${node.lng.toFixed(4)}`
            : node.name
        ])
      ),
      pending: 0
    });
  }

  const layoutReply = handleLayoutMutation(pathname, method, body);
  if (layoutReply) return layoutReply;

  if (pathname === '/api/ports') {
    if (method === 'GET') {
      return jsonResponse({
        ports: [{ device: 'SIM-GW-01', description: 'Simulated mesh gateway', hwid: 'SIM-GATEWAY-01' }],
        is_connected: true,
        current_port: 'SIM-GW-01',
        baudrate: 115200
      });
    }
  }

  if (pathname === '/api/ports/config' && method === 'POST') {
    return jsonResponse({ status: 'success', port: body?.port ?? 'SIM-GW-01', baudrate: body?.baudrate ?? 115200 });
  }

  if (pathname === '/api/mqtt') {
    if (method === 'GET') {
      return jsonResponse({ connected: false, host: '', port: 1883, topic: '', status: 'DISCONNECTED' });
    }
  }

  if (pathname === '/api/mqtt/config' && method === 'POST') {
    return jsonResponse({ status: 'success', message: 'Demo mode uses the simulated mesh gateway; MQTT configuration is ignored.' });
  }

  if (pathname === '/api/stream') {
    if (method === 'GET') return jsonResponse({ stream: 'serial', active: 'serial' });
    return jsonResponse({ stream: 'serial', active: 'serial', message: 'Demo mode always uses the simulated serial gateway.' });
  }

  if (pathname === '/api/forecast/thresholds') {
    if (method === 'GET') {
      return jsonResponse({ pole_thresholds_cm: poleThresholdsCm, default_threshold_cm: defaultThresholdCm });
    }
    if (method === 'POST' && body) {
      const poleRaw = body.pole_id;
      const thresholdRaw = body.warning_threshold_cm;
      const threshold = thresholdRaw === null || thresholdRaw === undefined ? null : Number(thresholdRaw);
      if (poleRaw === null || poleRaw === undefined) {
        defaultThresholdCm = threshold;
      } else {
        poleThresholdsCm = { ...poleThresholdsCm, [Number(poleRaw)]: threshold };
      }
      return jsonResponse({ status: 'success', pole_thresholds_cm: poleThresholdsCm, default_threshold_cm: defaultThresholdCm });
    }
    return jsonResponse({ pole_thresholds_cm: poleThresholdsCm, default_threshold_cm: defaultThresholdCm });
  }

  if (pathname === '/api/thresholds' && method === 'GET') {
    return jsonResponse({
      water_warning_cm: defaultThresholdCm ?? FLOOD_WARNING_CM,
      water_critical_cm: 60,
      voltage_critical_v: 5.0,
      tilt_critical_deg: 15.0
    });
  }

  if (pathname === '/api/telemetry/recent' && method === 'GET') {
    const limit = Math.max(1, numericQuery(url, options, 'limit') ?? MAX_HISTORY_DOCS);
    const docs = historyDocs.slice(-limit);
    return jsonResponse({ data: docs });
  }

  if ((pathname === '/api/telemetry/series' || pathname === '/api/telemetry/history') && method === 'GET') {
    const rows = filterHistory(url, options);
    if (pathname === '/api/telemetry/series') {
      const maxPoints = numericQuery(url, options, 'points');
      const sliced = maxPoints && rows.length > maxPoints ? rows.slice(-maxPoints) : rows;
      return jsonResponse({ data: sliced });
    }
    const q = queryValue(url, options, 'q')?.trim().toLowerCase();
    let filtered = rows;
    if (q) {
      filtered = filtered.filter((doc) => JSON.stringify({
        node: doc.node.name,
        status: doc.status,
        alert: doc.device_alert?.text
      }).toLowerCase().includes(q));
    }
    const sortBy = queryValue(url, options, 'sort_by') ?? 'seq';
    const sortDir = queryValue(url, options, 'sort_dir') === 'asc' ? 'asc' : 'desc';
    const sorted = [...filtered].sort((a, b) => {
      let compare = 0;
      if (sortBy === 'timestamp' || sortBy === 'recorded_at') compare = Date.parse(a.recorded_at) - Date.parse(b.recorded_at);
      else if (sortBy === 'pole_id') compare = a.node.uid - b.node.uid;
      else compare = a.sequence - b.sequence;
      return sortDir === 'asc' ? compare : -compare;
    });
    const limit = Math.max(1, numericQuery(url, options, 'limit') ?? 20);
    const offset = Math.max(0, numericQuery(url, options, 'offset') ?? 0);
    return jsonResponse({ data: sorted.slice(offset, offset + limit), total: sorted.length });
  }

  if (pathname === '/api/telemetry/stats' && method === 'GET') {
    const rows = filterHistory(url, options);
    const stats = buildStats(rows);
    return jsonResponse({ poles: stats.poles, sample_count: stats.sample_count });
  }

  if (pathname === '/api/telemetry/reset' && method === 'POST') {
    resetSimulation();
    return jsonResponse({ status: 'success', message: 'Simulated telemetry reset.' });
  }

  if (pathname === '/api/alerts/summary' && method === 'GET') {
    const rows = filterAlerts(url, options);
    const bySeverity: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const alert of rows) {
      bySeverity[alert.severity] = (bySeverity[alert.severity] ?? 0) + 1;
      byStatus[alert.status] = (byStatus[alert.status] ?? 0) + 1;
    }
    return jsonResponse({
      total: rows.length,
      open: rows.filter((alert) => alert.status !== 'RESOLVED').length,
      by_severity: bySeverity,
      by_status: byStatus,
      database_connected: true
    });
  }

  if (pathname === '/api/alerts' && method === 'GET') {
    const rows = filterAlerts(url, options);
    const sorted = [...rows].sort((a, b) => Date.parse(b.triggered_at) - Date.parse(a.triggered_at));
    const limit = numericQuery(url, options, 'limit');
    const limited = limit !== null ? sorted.slice(0, Math.max(1, limit)) : sorted;
    return jsonResponse({ alerts: limited, count: limited.length });
  }

  if (pathname === '/api/alerts/resolve-multiple' && method === 'POST') {
    const ids = Array.isArray(body?.alert_ids) ? (body.alert_ids as unknown[]).map(Number) : [];
    const resolvedBy = typeof body?.resolved_by === 'string' ? body.resolved_by : 'Demo Operator';
    const now = new Date().toISOString();
    const resolved: PersistentAlert[] = [];
    for (const id of ids) {
      const updated = applyAlertUpdate(id, { status: 'RESOLVED', resolved_at: now, resolved_by: resolvedBy });
      if (updated) resolved.push(updated);
    }
    return jsonResponse({ status: 'success', resolved_alerts: resolved });
  }

  if (pathname === '/api/alerts/resolve-all' && method === 'POST') {
    const poleFilter = numericQuery(url, options, 'pole_id');
    const resolvedBy = typeof body?.resolved_by === 'string' ? body.resolved_by : 'Demo Operator';
    const now = new Date().toISOString();
    alerts = alerts.map((alert) => {
      if (alert.status === 'RESOLVED') return alert;
      if (poleFilter !== null && alert.pole_id !== poleFilter) return alert;
      return { ...alert, status: 'RESOLVED', resolved_at: now, resolved_by: resolvedBy, updated_at: now };
    });
    notifyAlerts({ type: 'ALL_ALERTS_RESOLVED', ...(poleFilter !== null ? { pole_id: poleFilter } : {}) });
    return jsonResponse({ status: 'success' });
  }

  const alertAction = pathname.match(/^\/api\/alerts\/(\d+)\/(assign|status|resolve)$/);
  if (alertAction) {
    const alertId = Number(alertAction[1]);
    const action = alertAction[2];
    const allowed = method === 'POST' || (action === 'status' && method === 'PATCH');
    if (allowed) {
      const existing = alerts.find((alert) => alert.id === alertId);
      if (!existing) return jsonResponse({ detail: 'Alert not found' }, 404);
      const now = new Date().toISOString();
      if (action === 'assign') {
        const updated = applyAlertUpdate(alertId, {
          status: 'ASSIGNED',
          assigned_to: typeof body?.assigned_to === 'string' ? body.assigned_to : null,
          assigned_at: now,
          notes: typeof body?.notes === 'string' ? body.notes : existing.notes ?? null
        });
        return jsonResponse({ status: 'success', alert: updated });
      }
      if (action === 'status') {
        const nextStatus = body?.status;
        const updated = applyAlertUpdate(alertId, {
          status: typeof nextStatus === 'string' ? (nextStatus as PersistentAlert['status']) : existing.status,
          notes: typeof body?.notes === 'string' ? body.notes : existing.notes ?? null
        });
        return jsonResponse({ status: 'success', alert: updated });
      }
      const updated = applyAlertUpdate(alertId, {
        status: 'RESOLVED',
        resolved_at: now,
        resolved_by: typeof body?.resolved_by === 'string' ? body.resolved_by : 'Demo Operator'
      });
      return jsonResponse({ status: 'success', alert: updated });
    }
  }

  if (pathname === '/api/forecast/evaluation' && method === 'GET') {
    return jsonResponse({
      threshold_cm: numericQuery(url, options, 'threshold_cm') ?? 10,
      crossings_scored: 0,
      crossings_warned: 0,
      detection_rate: null,
      warning_episodes: 0,
      false_warning_episodes: 0,
      false_warning_ratio: null,
      median_lead_time_minutes: null,
      detection_rate_change_points: null,
      source: 'demo-in-browser'
    });
  }

  if (pathname === '/api/ai/status' && method === 'GET') {
    return jsonResponse({ model: 'Simulation demo', online: false });
  }

  if (pathname === '/api/ai/chat' && method === 'POST') {
    const info = scenarioInfo(state.scenario);
    const open = alerts.filter((alert) => alert.status !== 'RESOLVED');
    const summary = open.length
      ? `The demo is showing ${info.label} with ${open.length} open alert${open.length === 1 ? '' : 's'}: ${open.map((alert) => alert.title).join('; ')}.`
      : `The demo is showing ${info.label} with no open alerts.`;
    const text = `${summary} The AI provider is not connected in this static browser preview. Use the scenario selector above to switch hazards.`;
    const lines = [
      JSON.stringify({ type: 'token', text }),
      JSON.stringify({ type: 'done', engine: 'Demo preview' })
    ];
    return new Response(`${lines.join('\n')}\n`, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' }
    });
  }

  if (pathname === '/api/ai/settings') {
    const current = {
      provider: 'bedrock',
      ollama_host: '',
      ollama_model: '',
      bedrock_model: 'simulation-demo',
      bedrock_configured: false,
      ollama_configured: false
    };
    if (method === 'POST' && body) {
      return jsonResponse({ ...current, provider: body.provider === 'ollama' ? 'ollama' : 'bedrock', ollama_host: String(body.ollama_host ?? ''), ollama_model: String(body.ollama_model ?? '') });
    }
    return jsonResponse(current);
  }

  if (pathname === '/api/users/me' && method === 'GET') {
    return jsonResponse({ user: DEMO_USER, role: DEMO_USER.role });
  }

  if (pathname === '/api/users/me/sessions' && method === 'GET') {
    return jsonResponse({ sessions: [DEMO_SESSION] });
  }

  if (pathname === '/api/users' && method === 'GET') {
    return jsonResponse({ users: [DEMO_USER] });
  }

  if (pathname.startsWith('/api/users/')) {
    return jsonResponse({ status: 'success', user: DEMO_USER, sessions: [DEMO_SESSION], discarded: 0, revoked: 0 });
  }

  if (pathname === '/api/call-contacts') {
    if (method === 'GET') return jsonResponse({ contacts: [] });
    if (method === 'POST') {
      return jsonResponse({
        id: `demo-contact-${Date.now()}`,
        label: String(body?.label ?? 'Contact'),
        phone_e164: String(body?.phone ?? body?.phone_e164 ?? ''),
        network_ids: [],
        verified: false,
        enabled: true
      });
    }
  }

  if (pathname.startsWith('/api/call-contacts/')) {
    if (method === 'DELETE') return jsonResponse({ deleted: true });
    return jsonResponse({ status: 'success', id: pathname.split('/')[3], label: 'Contact', phone_e164: '', network_ids: [], verified: false, enabled: true });
  }

  if (pathname === '/api/nodes/scan' || pathname === '/api/ports/scan') {
    return jsonResponse({ ports: [], nodes: [], discovered: [] });
  }

  if (pathname === '/api/telemetry/export') {
    return jsonResponse({ detail: 'CSV export is disabled in the static browser demo.' }, 404);
  }

  if (method === 'DELETE') return emptyResponse();

  return jsonResponse({ ok: true, simulated: true, stream: 'serial', data: [], alerts: [], count: 0 });
}

// The dashboard fetches the recent history before the operator presses Play,
// so start with one paused frame of the baseline scenario.
replaceAlerts('normal');
publishSnapshot('normal', 0, false);
