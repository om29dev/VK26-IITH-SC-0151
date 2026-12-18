import type { TelemetryPacket } from '../types/telemetry';

export type SimulationScenario = 'normal' | 'flood' | 'voltage_leak' | 'pole_tilt';

export interface SimulationState {
  running: boolean;
  scenario: SimulationScenario;
  tick: number;
}

type Listener = (packets: TelemetryPacket[]) => void;
type StateListener = (state: SimulationState) => void;

const SIM_NODES = [
  { uid: 1, number: 1, name: 'Pole 1 - Main Junction', lat: 19.076, lng: 72.8777, network: 'mesh-alpha', role: 'sensor' },
  { uid: 2, number: 2, name: 'Pole 2 - Market Road', lat: 19.0772, lng: 72.8791, network: 'mesh-alpha', role: 'sensor' },
  { uid: 3, number: 3, name: 'Pole 3 - Substation Gate', lat: 19.0751, lng: 72.8805, network: 'mesh-alpha', role: 'gateway' },
];

let state: SimulationState = {
  running: false,
  scenario: 'normal',
  tick: 0,
};

let timerId: number | null = null;
const packetListeners = new Set<Listener>();
const stateListeners = new Set<StateListener>();
let historyBuffer: TelemetryPacket[] = [];

function notifyState() {
  for (const cb of stateListeners) cb({ ...state });
}

function buildPacket(uid: number, tick: number, scenario: SimulationScenario): TelemetryPacket {
  const now = Date.now() / 1000;
  const jitter = (amp: number) => (Math.random() - 0.5) * amp;

  let waterDepth = 2.0 + jitter(0.6);
  let voltage = 0.4 + jitter(0.2);
  let currentA = 1.2 + jitter(0.2);
  let tiltAngle = 1.2 + jitter(0.5);
  let tilted = false;
  let anomalyScore = 0.08 + Math.random() * 0.05;
  let isMlAnomaly = false;

  if (scenario === 'flood') {
    if (uid === 1 || uid === 2) {
      waterDepth = Math.min(85, 18 + tick * 2.2 + jitter(1.5));
      anomalyScore = waterDepth > 35 ? 0.72 : 0.35;
      isMlAnomaly = waterDepth > 40;
    }
  } else if (scenario === 'voltage_leak') {
    if (uid === 2) {
      voltage = 14.5 + Math.sin(tick * 0.5) * 3.5 + jitter(0.8);
      waterDepth = 22 + jitter(1.2);
      currentA = 4.8 + jitter(0.4);
      anomalyScore = 0.89;
      isMlAnomaly = true;
    }
  } else if (scenario === 'pole_tilt') {
    if (uid === 3) {
      tiltAngle = Math.min(28, 12 + tick * 0.8 + jitter(0.6));
      tilted = tiltAngle > 15;
      anomalyScore = tilted ? 0.84 : 0.45;
      isMlAnomaly = tilted;
    }
  }

  const power = Number((voltage * currentA).toFixed(2));
  return {
    pole_id: uid,
    timestamp: now,
    water_depth: Number(waterDepth.toFixed(2)),
    is_upright: !tilted,
    tilted,
    tilt_angle: Number(tiltAngle.toFixed(2)),
    voltage: Number(voltage.toFixed(2)),
    current_a: Number(currentA.toFixed(2)),
    power,
    energy: Number((tick * 0.012).toFixed(3)),
    frequency: Number((50 + jitter(0.08)).toFixed(2)),
    pf: Number((0.96 + jitter(0.02)).toFixed(2)),
    accel_x: Number((tilted ? 0.28 : 0.02 + jitter(0.01)).toFixed(3)),
    accel_y: Number((0.01 + jitter(0.01)).toFixed(3)),
    accel_z: Number((tilted ? 0.94 : 0.99 + jitter(0.01)).toFixed(3)),
    gyro_x: Number(jitter(0.2).toFixed(2)),
    gyro_y: Number(jitter(0.2).toFixed(2)),
    gyro_z: Number(jitter(0.2).toFixed(2)),
    pitch: Number((tiltAngle * 0.7).toFixed(2)),
    roll: Number((tiltAngle * 0.5).toFixed(2)),
    anomaly_score: Number(anomalyScore.toFixed(3)),
    is_ml_anomaly: isMlAnomaly,
    sensors: {
      water_depth: 'OK',
      voltage: 'OK',
      current_a: 'OK',
      tilt: 'OK',
    },
  } as unknown as TelemetryPacket;
}

function stepSimulation() {
  state.tick += 1;
  const batch = SIM_NODES.map((n) => buildPacket(n.uid, state.tick, state.scenario));
  historyBuffer = [...historyBuffer.slice(-270), ...batch];
  for (const cb of packetListeners) cb(batch);
  notifyState();
}

export function startSimulation() {
  if (state.running) return;
  state.running = true;
  if (timerId === null) {
    stepSimulation();
    timerId = window.setInterval(stepSimulation, 1000);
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

export function resetSimulation() {
  pauseSimulation();
  state.tick = 0;
  historyBuffer = [];
  notifyState();
}

export function setSimulationScenario(scenario: SimulationScenario) {
  state.scenario = scenario;
  notifyState();
}

export function getSimulationState(): SimulationState {
  return { ...state };
}

export function subscribeSimulationState(cb: StateListener): () => void {
  stateListeners.add(cb);
  cb({ ...state });
  return () => stateListeners.delete(cb);
}

export function subscribeSimTelemetry(cb: Listener): () => void {
  packetListeners.add(cb);
  return () => packetListeners.delete(cb);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function handleSimulatedApi(path: string): Promise<Response> {
  const cleanPath = path.split('?')[0];

  if (cleanPath === '/api/health') {
    return jsonResponse({ status: 'ok', database: true, mode: 'simulation' });
  }
  if (cleanPath === '/api/nodes') {
    return jsonResponse({ nodes: SIM_NODES });
  }
  if (cleanPath === '/api/ports') {
    return jsonResponse({ ports: [{ device: 'SIM-COM1', description: 'Simulated Mesh Gateway' }], is_connected: state.running, current_port: 'SIM-COM1' });
  }
  if (cleanPath === '/api/mqtt') {
    return jsonResponse({ connected: false });
  }
  if (cleanPath === '/api/stream') {
    return jsonResponse({ stream: 'serial' });
  }
  if (cleanPath === '/api/thresholds') {
    return jsonResponse({ water_warning_cm: 30, water_critical_cm: 60, voltage_critical_v: 5.0, tilt_critical_deg: 15.0 });
  }
  if (cleanPath === '/api/telemetry/recent' || cleanPath === '/api/telemetry/history') {
    return jsonResponse({ data: historyBuffer });
  }
  if (cleanPath === '/api/alerts') {
    return jsonResponse({ alerts: [], count: 0 });
  }
  if (cleanPath === '/api/users' || cleanPath === '/api/contacts') {
    return jsonResponse({ items: [], users: [], contacts: [] });
  }
  return jsonResponse({ ok: true, simulated: true });
}
