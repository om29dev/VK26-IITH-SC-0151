import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SIMULATION_SCENARIOS,
  getSimulationAlerts,
  getSimulationHistory,
  getSimulationState,
  handleSimulatedApi,
  isSimulationPaused,
  pauseSimulation,
  resetSimulation,
  scenarioInfo,
  setSimulationScenario,
  startSimulation,
  subscribeSimAlerts,
  subscribeSimTelemetry,
  subscribeSimulationState,
  toggleSimulation,
  type SimulationScenario,
  type SimulatedApiOptions
} from '../simulation/simEngine';
import { fromWire, type WireTelemetry } from '../utils/wire';

const call = async (path: string, options: SimulatedApiOptions = {}) => {
  const response = await handleSimulatedApi(path, options);
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { response, body: body as Record<string, unknown> };
};

const packetsForScenario = (scenario: SimulationScenario) => {
  setSimulationScenario(scenario);
  return getSimulationHistory().map(fromWire);
};

afterEach(() => {
  pauseSimulation();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('simulation scenarios', () => {
  it('offers the six documented scenarios', () => {
    expect(SIMULATION_SCENARIOS.map((item) => item.label)).toEqual([
      'Normal Mesh Baseline',
      'Water Electrification',
      'Thermal Fire Outbreak',
      'Severe Flood Level',
      'Structural Tilt / Fallen',
      'Toxic Gas Spike'
    ]);
    expect(scenarioInfo('thermal_fire')).toMatchObject({ poleId: 3, tone: 'fire' });
    expect(scenarioInfo('missing' as SimulationScenario).id).toBe('normal');
  });

  it('keeps the baseline mesh upright and within safe limits', () => {
    const packets = packetsForScenario('normal');
    expect(packets).toHaveLength(3);
    for (const packet of packets) {
      expect(packet.is_upright).toBe(true);
      expect(packet.temperature).toBeGreaterThan(26);
      expect(packet.temperature).toBeLessThan(28);
      expect(packet.voltage).toBeLessThan(1);
      expect(packet.water_depth).toBeLessThan(1);
      expect(packet.is_ml_anomaly).toBe(false);
      expect(packet.status).toBe('NORMAL');
      expect(packet.sensors?.voltage?.status).toBe('CONNECTED');
      expect(packet.sensors?.tilt?.is_upright).toBe(true);
    }
    expect(getSimulationAlerts()).toHaveLength(0);
    expect(packets[0].flood_forecast?.horizons['5']).toBeCloseTo(packets[0].water_depth ?? 0, 1);
  });

  it('drives each hazard with the highlighted pole readings', () => {
    const water = packetsForScenario('water_electrification');
    const wetPole = water.find((packet) => packet.pole_id === 1)!;
    expect(wetPole.voltage).toBeGreaterThan(11);
    expect(wetPole.water_depth).toBeGreaterThan(15);
    expect(wetPole.electrocution_risk_index).toBeGreaterThan(50);
    expect(wetPole.is_ml_anomaly).toBe(true);
    expect(wetPole.status).toBe('CRITICAL');

    const fire = packetsForScenario('thermal_fire');
    const burningPole = fire.find((packet) => packet.pole_id === 3)!;
    expect(burningPole.temperature).toBeGreaterThan(60);
    expect(burningPole.fire_combustion_index).toBeGreaterThan(75);
    expect(burningPole.mq2).toBeGreaterThan(300);
    expect(burningPole.mq135).toBeGreaterThan(150);
    expect(burningPole.status).toBe('CRITICAL');

    const flood = packetsForScenario('severe_flood');
    const floodedPole = flood.find((packet) => packet.pole_id === 2)!;
    expect(floodedPole.water_depth).toBeGreaterThanOrEqual(118);
    expect(floodedPole.rise_rate).toBeGreaterThan(0.5);
    expect(floodedPole.flood_forecast?.status).toBe('MODEL_READY');
    expect(floodedPole.flood_forecast?.horizons['15']).toBeGreaterThan(118);
    expect(floodedPole.status).toBe('WARNING');

    const tilt = packetsForScenario('structural_tilt');
    const leaningPole = tilt.find((packet) => packet.pole_id === 2)!;
    expect(leaningPole.is_upright).toBe(false);
    expect(leaningPole.tilt_angle).toBeGreaterThanOrEqual(15);
    expect(leaningPole.sensors?.tilt?.val).toBe(0);
    expect(leaningPole.status).toBe('CRITICAL');

    const gas = packetsForScenario('toxic_gas');
    const gassyPole = gas.find((packet) => packet.pole_id === 1)!;
    expect(gassyPole.mq7).toBeGreaterThan(50);
    expect(gassyPole.mq135).toBeGreaterThan(150);
    expect(gassyPole.mq136).toBeGreaterThan(15);
    expect(gassyPole.status).toBe('CRITICAL');
  });

  it('publishes snapshots and alert events to subscribers', () => {
    setSimulationScenario('normal');
    const packets: number[] = [];
    const states: string[] = [];
    const events: string[] = [];
    const unsubTelemetry = subscribeSimTelemetry((batch) => packets.push(batch.length));
    const unsubState = subscribeSimulationState((next) => states.push(`${next.scenario}:${next.running}`));
    const unsubAlerts = subscribeSimAlerts((event) => {
      events.push(event.type === 'NEW_ALERT' ? `${event.type}:${event.alert.title}` : event.type);
    });
    expect(packets).toEqual([3]);
    expect(states).toContain('normal:false');

    setSimulationScenario('water_electrification');
    expect(packets).toEqual([3, 3]);
    expect(states.at(-1)).toBe('water_electrification:false');
    expect(events).toContain('ALERTS_CLEARED');
    expect(events).toContain('NEW_ALERT:Voltage leak in submerged probe');

    const before = states.length;
    setSimulationScenario('water_electrification');
    expect(states).toHaveLength(before);

    unsubTelemetry();
    unsubState();
    unsubAlerts();
    setSimulationScenario('normal');
    expect(packets).toHaveLength(2);
    expect(states).toHaveLength(before);
  });

  it('advances while running and stops on pause or reset', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
    setSimulationScenario('thermal_fire');
    resetSimulation();
    expect(getSimulationState()).toMatchObject({ tick: 0, running: false, scenario: 'thermal_fire' });
    expect(getSimulationHistory()).toHaveLength(3);

    startSimulation();
    expect(getSimulationState()).toMatchObject({ tick: 1, running: true });
    expect(getSimulationHistory()).toHaveLength(6);
    startSimulation();
    expect(getSimulationHistory()).toHaveLength(6);

    vi.advanceTimersByTime(3000);
    expect(getSimulationState().tick).toBe(4);
    expect(getSimulationHistory()).toHaveLength(15);
    expect(getSimulationHistory().at(-1)?.sequence).toBe(5);

    pauseSimulation();
    vi.advanceTimersByTime(3000);
    expect(getSimulationState()).toMatchObject({ tick: 4, running: false });
    expect(getSimulationHistory()).toHaveLength(15);
    pauseSimulation();
    expect(getSimulationState().running).toBe(false);

    toggleSimulation();
    expect(getSimulationState().running).toBe(true);
    expect(getSimulationHistory()).toHaveLength(18);
    toggleSimulation();
    expect(getSimulationState().running).toBe(false);

    resetSimulation();
    expect(getSimulationState().tick).toBe(0);
    expect(getSimulationHistory().every((doc) => doc.sequence === 1)).toBe(true);

    vi.stubEnv('VITE_SIMULATION_MODE', 'true');
    expect(isSimulationPaused()).toBe(true);
    startSimulation();
    expect(isSimulationPaused()).toBe(false);
    pauseSimulation();
    expect(isSimulationPaused()).toBe(true);
    vi.unstubAllEnvs();
    expect(isSimulationPaused()).toBe(false);
  });
});

describe('simulated REST API', () => {
  it('runs the alert workflow from assign through resolve', async () => {
    setSimulationScenario('water_electrification');
    const events: string[] = [];
    const unsubscribe = subscribeSimAlerts((event) => events.push(event.type));
    const list = await call('/api/alerts?limit=250');
    const alerts = list.body.alerts as Array<Record<string, unknown>>;
    expect(alerts).toHaveLength(1);
    const id = alerts[0].id as number;
    expect(alerts[0]).toMatchObject({ pole_id: 1, status: 'UNRESOLVED', severity: 'critical', trigger_value: 12.4 });

    const summary = await call('/api/alerts/summary');
    expect(summary.body).toMatchObject({ total: 1, open: 1, by_severity: { critical: 1 }, by_status: { UNRESOLVED: 1 } });

    expect((await call('/api/alerts?pole_id=2')).body.alerts).toHaveLength(0);
    expect((await call('/api/alerts?node=1')).body.alerts).toHaveLength(1);
    expect((await call('/api/alerts?start=2099-01-01T00:00:00Z')).body.alerts).toHaveLength(0);
    expect((await call('/api/alerts?end=2000-01-01T00:00:00Z')).body.alerts).toHaveLength(0);
    expect((await call('/api/alerts/summary', { query: { node: 2 } })).body.total).toBe(0);

    const assigned = await call(`/api/alerts/${id}/assign`, {
      method: 'POST',
      json: { assigned_to: 'Asha', notes: 'On my way' }
    });
    expect(assigned.body.alert).toMatchObject({ status: 'ASSIGNED', assigned_to: 'Asha', notes: 'On my way' });
    const assignedWithoutNote = await call(`/api/alerts/${id}/assign`, {
      method: 'POST',
      json: { assigned_to: 'Ravi' }
    });
    expect(assignedWithoutNote.body.alert).toMatchObject({ assigned_to: 'Ravi', notes: 'On my way' });

    const inProgress = await call(`/api/alerts/${id}/status`, {
      method: 'PATCH',
      json: { status: 'IN_PROGRESS', notes: 'Tracking' }
    });
    expect(inProgress.body.alert).toMatchObject({ status: 'IN_PROGRESS', notes: 'Tracking' });
    const postedStatus = await call(`/api/alerts/${id}/status`, {
      method: 'POST',
      json: { status: 'ASSIGNED' }
    });
    expect(postedStatus.body.alert).toMatchObject({ status: 'ASSIGNED', notes: 'Tracking' });

    const missing = await call('/api/alerts/999/resolve', { method: 'POST', json: { resolved_by: 'Asha' } });
    expect(missing.response.status).toBe(404);

    const resolved = await call(`/api/alerts/${id}/resolve`, { method: 'POST', json: { resolved_by: 'Asha' } });
    expect(resolved.body.alert).toMatchObject({ status: 'RESOLVED', resolved_by: 'Asha' });
    expect(events).toContain('ALERT_UPDATED');

    setSimulationScenario('thermal_fire');
    const fireId = getSimulationAlerts()[0].id;
    const multiple = await call('/api/alerts/resolve-multiple', {
      method: 'POST',
      json: { alert_ids: [fireId], resolved_by: 'Ravi' }
    });
    expect(multiple.body.resolved_alerts).toHaveLength(1);
    const emptyMultiple = await call('/api/alerts/resolve-multiple', { method: 'POST', json: {} });
    expect(emptyMultiple.body.resolved_alerts).toEqual([]);

    setSimulationScenario('toxic_gas');
    const keep = await call('/api/alerts/resolve-all', { method: 'POST', query: { pole_id: 2 }, json: { resolved_by: 'Ravi' } });
    expect(keep.body.status).toBe('success');
    expect(getSimulationAlerts()[0].status).toBe('UNRESOLVED');
    await call('/api/alerts/resolve-all', { method: 'POST', query: { pole_id: 1 }, json: {} });
    expect(getSimulationAlerts()[0].status).toBe('RESOLVED');
    await call('/api/alerts/resolve-all', { method: 'POST', json: {} });
    expect(events).toContain('ALL_ALERTS_RESOLVED');
    unsubscribe();
  });

  it('serves telemetry history, filters and report statistics', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
    setSimulationScenario('severe_flood');
    resetSimulation();
    startSimulation();
    vi.advanceTimersByTime(2000);
    pauseSimulation();

    const recent = await call('/api/telemetry/recent?limit=4');
    expect(recent.body.data as unknown[]).toHaveLength(4);
    const defaultRecent = await call('/api/telemetry/recent');
    expect(defaultRecent.body.data as unknown[]).toHaveLength(12);

    const series = await call('/api/telemetry/series?pole_id=2&points=2&since_timestamp=0');
    const seriesRows = (series.body.data as unknown[]).map((row) => fromWire(row as WireTelemetry));
    expect(seriesRows).toHaveLength(2);
    expect(seriesRows.every((packet) => packet.pole_id === 2)).toBe(true);

    const history = await call('/api/telemetry/history', {
      query: { pole_id: 2, limit: 2, offset: 1, sort_by: 'timestamp', sort_dir: 'asc' }
    });
    expect(history.body.total).toBe(4);
    expect(history.body.data as unknown[]).toHaveLength(2);

    const byPole = await call('/api/telemetry/history', { query: { sort_by: 'pole_id', sort_dir: 'desc', limit: 50 } });
    expect(byPole.body.total).toBe(12);
    const search = await call('/api/telemetry/history', { query: { q: 'severe flood', limit: 50 } });
    expect((search.body.data as Array<Record<string, unknown>>).length).toBe(4);
    expect((await call('/api/telemetry/history', { query: { q: 'no such reading' } })).body.total).toBe(0);
    expect((await call('/api/telemetry/history', { query: { is_upright: false } })).body.total).toBe(0);
    expect((await call('/api/telemetry/history', { query: { is_upright: true, limit: 50 } })).body.total).toBe(12);
    expect((await call('/api/telemetry/history', { query: { start: '2099-01-01T00:00:00Z' } })).body.total).toBe(0);
    expect((await call('/api/telemetry/history', { query: { end: '2000-01-01T00:00:00Z' } })).body.total).toBe(0);
    expect((await call('/api/telemetry/history', { query: { since_timestamp: 0, until_timestamp: 4102444800 } })).body.total).toBe(12);

    const stats = await call('/api/telemetry/stats', { query: { since_timestamp: 0 } });
    expect(stats.body.sample_count).toBe(12);
    const poles = stats.body.poles as Record<string, Record<string, unknown>>;
    expect(Object.keys(poles)).toEqual(['1', '2', '3']);
    const pole2 = poles['2'];
    expect(pole2.sample_count).toBe(4);
    expect((pole2.water_depth as { min: number; avg: number; max: number }).max).toBeGreaterThanOrEqual(118);
    expect((pole2.voltage as { avg: number }).avg).toBeGreaterThan(0);
    expect((pole2.fire_combustion_index as { avg: number }).avg).toBeGreaterThan(0);
    expect(pole2.tilt_incidents).toBe(0);

    setSimulationScenario('structural_tilt');
    const tiltStats = await call('/api/telemetry/stats');
    const tilted = (tiltStats.body.poles as Record<string, Record<string, unknown>>)['2'];
    expect(tilted.tilt_incidents).toBe(1);
    expect(tilted.ml_anomalies).toBe(1);
    expect(tilted.max_anomaly_score as number).toBeGreaterThan(0.9);

    const reset = await call('/api/telemetry/reset', { method: 'POST' });
    expect(reset.body.status).toBe('success');
    expect(getSimulationHistory()).toHaveLength(3);
    const exported = await call('/api/telemetry/export');
    expect(exported.response.status).toBe(404);
    const deleted = await handleSimulatedApi('/api/anything', { method: 'DELETE' });
    expect(deleted.status).toBe(204);
  });

  it('manages the node layout, networks, ports and settings', async () => {
    const original = (await call('/api/nodes')).body;
    expect(original.nodes as unknown[]).toHaveLength(3);
    expect(original.networks as unknown[]).toHaveLength(1);

    const addresses = await call('/api/nodes/addresses');
    expect(Object.keys(addresses.body.addresses as object)).toEqual(['1', '2', '3']);
    expect(addresses.body.pending).toBe(0);

    const added = await call('/api/nodes/add', { method: 'POST', json: { count: 2, network: null } });
    expect(added.body.nodes as unknown[]).toHaveLength(5);
    const single = await call('/api/nodes', { method: 'POST', json: {} });
    expect(single.body.nodes as unknown[]).toHaveLength(6);

    const created = await call('/api/nodes/4', {
      method: 'PATCH',
      json: {
        number: 40,
        name: 'Riverside',
        role: 'gateway',
        lat: 19.1,
        lng: 72.9,
        radius: 180,
        sensors: ['voltage'],
        hardware_id: 'HW-4',
        placed: true,
        ignored: 'value'
      }
    });
    const createdNode = (created.body.nodes as Array<Record<string, unknown>>).find((node) => node.uid === 4)!;
    expect(createdNode).toMatchObject({
      number: 40,
      name: 'Riverside',
      role: 'gateway',
      lat: 19.1,
      lng: 72.9,
      radius: 180,
      sensors: ['voltage'],
      hardware_id: 'HW-4',
      placed: true
    });
    expect(createdNode).not.toHaveProperty('ignored');

    const unplaced = await call('/api/nodes/4', { method: 'PATCH', json: { lat: null, lng: null } });
    const unplacedNode = (unplaced.body.nodes as Array<Record<string, unknown>>).find((node) => node.uid === 4)!;
    expect(unplacedNode.lat).toBeNull();
    const plainAddress = (await call('/api/nodes/addresses')).body.addresses as Record<string, string>;
    expect(plainAddress['4']).toBe('Riverside');

    const assigned = await call('/api/nodes/4/assign-device', { method: 'POST', json: { detected_uid: 7 } });
    const assignedNode = (assigned.body.nodes as Array<Record<string, unknown>>).find((node) => node.uid === 4)!;
    expect(assignedNode.hardware_id).toBe('SIM-NODE-7');

    const deleted = await call('/api/nodes/6', { method: 'DELETE' });
    expect(deleted.body.nodes as unknown[]).toHaveLength(5);

    const current = (await call('/api/nodes')).body;
    const layout = await call('/api/nodes/layout', {
      method: 'PUT',
      json: { nodes: current.nodes, networks: current.networks }
    });
    expect(layout.body.nodes as unknown[]).toHaveLength(5);
    const noNetwork = await call('/api/nodes/layout', {
      method: 'POST',
      json: { nodes: current.nodes }
    });
    expect((noNetwork.body.networks as unknown[]).length).toBe(1);
    const rejected = await call('/api/nodes/layout', { method: 'PUT', json: null });
    expect(rejected.body.nodes as unknown[]).toHaveLength(5);

    const network = await call('/api/networks/1', { method: 'PATCH', json: { name: 'Campus Mesh', serial_port: 'COM9' } });
    expect((network.body.networks as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'Campus Mesh', serial_port: 'COM9' });
    const unknownNetwork = await call('/api/networks/99', { method: 'PATCH', json: { name: 'None' } });
    expect((unknownNetwork.body.networks as Array<Record<string, unknown>>)[0].name).toBe('Campus Mesh');

    await call('/api/nodes/layout', { method: 'PUT', json: original });

    const ports = await call('/api/ports');
    expect(ports.body.is_connected).toBe(true);
    const configuredPort = await call('/api/ports/config', { method: 'POST', json: { port: 'COM3', baudrate: 57600 } });
    expect(configuredPort.body).toMatchObject({ port: 'COM3', baudrate: 57600 });
    const defaultPort = await call('/api/ports/config', { method: 'POST' });
    expect(defaultPort.body).toMatchObject({ port: 'SIM-GW-01', baudrate: 115200 });

    expect((await call('/api/mqtt')).body.connected).toBe(false);
    expect((await call('/api/mqtt/config', { method: 'POST', json: {} })).body.status).toBe('success');
    expect((await call('/api/stream')).body.stream).toBe('serial');
    expect((await call('/api/stream', { method: 'POST', json: { stream: 'mqtt' } })).body.stream).toBe('serial');

    const initialThresholds = await call('/api/forecast/thresholds');
    expect(initialThresholds.body.default_threshold_cm).toBe(15);
    await call('/api/forecast/thresholds', {
      method: 'POST',
      json: { pole_id: 2, warning_threshold_cm: 22 }
    });
    await call('/api/forecast/thresholds', {
      method: 'POST',
      json: { pole_id: null, warning_threshold_cm: 18 }
    });
    const thresholds = await call('/api/forecast/thresholds');
    expect(thresholds.body).toMatchObject({ pole_thresholds_cm: { '2': 22 }, default_threshold_cm: 18 });
    const genericThresholds = await call('/api/thresholds');
    expect(genericThresholds.body).toMatchObject({ water_warning_cm: 18, voltage_critical_v: 5, tilt_critical_deg: 15 });
    const postedThresholds = await call('/api/forecast/thresholds', { method: 'POST', json: {} });
    expect(postedThresholds.body.default_threshold_cm).toBeNull();
    const fallbackThresholds = await call('/api/forecast/thresholds', { method: 'PUT' });
    expect(fallbackThresholds.body.default_threshold_cm).toBeNull();

    expect((await call('/api/health')).body).toMatchObject({ status: 'ok', mode: 'simulation' });
    expect((await call('/api/telemetry/db-config')).body.connected).toBe(true);
    expect((await call('/api/telemetry/db-config', { method: 'POST', json: {} })).body.status).toBe('success');
  });

  it('answers AI, user, contact and discovery endpoints gracefully', async () => {
    setSimulationScenario('toxic_gas');
    const status = await call('/api/ai/status');
    expect(status.body).toMatchObject({ model: 'Simulation demo', online: false });
    const settings = await call('/api/ai/settings');
    expect(settings.body.provider).toBe('bedrock');
    const updated = await call('/api/ai/settings', {
      method: 'POST',
      json: { provider: 'ollama', ollama_host: 'http://localhost:11434', ollama_model: 'qwen2.5:7b' }
    });
    expect(updated.body).toMatchObject({ provider: 'ollama', ollama_host: 'http://localhost:11434', ollama_model: 'qwen2.5:7b' });
    const bedrock = await call('/api/ai/settings', { method: 'POST', json: { provider: 'bedrock' } });
    expect(bedrock.body.provider).toBe('bedrock');

    const chat = await call('/api/ai/chat', { method: 'POST', json: { message: 'What needs attention?' } });
    expect(chat.response.status).toBe(200);
    expect(chat.response.headers.get('Content-Type')).toBe('application/x-ndjson');
    const lines = String(chat.body).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ type: 'token' });
    expect(String(lines[0].text)).toContain('Toxic Gas Spike');
    expect(String(lines[0].text)).toContain('Toxic gas spike');
    expect(lines[1]).toEqual({ type: 'done', engine: 'Demo preview' });

    setSimulationScenario('normal');
    const calmChat = await call('/api/ai/chat', { method: 'POST', json: {} });
    expect(String(calmChat.body)).toContain('Normal Mesh Baseline');
    expect(String(calmChat.body)).toContain('no open alerts');

    expect((await call('/api/users/me')).body).toMatchObject({ role: 'admin' });
    expect((await call('/api/users/me/sessions')).body.sessions as unknown[]).toHaveLength(1);
    expect((await call('/api/users')).body.users as unknown[]).toHaveLength(1);
    expect((await call('/api/users/me/sessions/discard-others', { method: 'POST' })).body.status).toBe('success');

    expect((await call('/api/call-contacts')).body.contacts).toEqual([]);
    const createdContact = await call('/api/call-contacts', {
      method: 'POST',
      json: { label: 'Site Lead', phone_e164: '+910000000000' }
    });
    expect(createdContact.body).toMatchObject({ label: 'Site Lead', phone_e164: '+910000000000', enabled: true });
    const phoneFallback = await call('/api/call-contacts', {
      method: 'POST',
      json: { label: 'Guard', phone: '+911111111111' }
    });
    expect(phoneFallback.body.phone_e164).toBe('+911111111111');
    expect((await call('/api/call-contacts/abc/confirm', { method: 'POST', json: { code: '123456' } })).body.status).toBe('success');
    expect((await call('/api/call-contacts/abc', { method: 'DELETE' })).body.deleted).toBe(true);

    const forecast = await call('/api/forecast/evaluation?threshold_cm=12');
    expect(forecast.body).toMatchObject({ threshold_cm: 12, crossings_scored: 0, source: 'demo-in-browser' });
    expect((await call('/api/forecast/evaluation')).body.threshold_cm).toBe(10);

    expect((await call('/api/nodes/scan')).body).toMatchObject({ ports: [], nodes: [], discovered: [] });
    expect((await call('/api/ports/scan')).body).toMatchObject({ ports: [], nodes: [], discovered: [] });
    expect((await call('/api/unknown', { method: 'GET' })).body).toMatchObject({ ok: true, simulated: true });
  });
});
