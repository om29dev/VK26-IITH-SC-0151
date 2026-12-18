/**
 * Live hazards: what the newest telemetry says right now, before anyone has
 * logged or acknowledged anything. The dashboard banner, the alerts page and
 * the header all count from this one list, so their numbers always agree.
 * Logged alerts (the database incident log) are a separate count.
 */
import {
  DEFAULT_FLOOD_WARNING_CM,
  FIRE_COMBUSTION_ALARM_INDEX,
  FIRE_TEMPERATURE_ALARM_C,
  HUMIDITY_WARNING_PCT,
  MQ135_AIR_QUALITY_ALARM_PPM,
  MQ136_H2S_ALARM_PPM,
  MQ7_CO_ALARM_PPM,
  OFFLINE_AFTER_SEC,
  TEMPERATURE_WARNING_C,
  VOLTAGE_ALARM_V
} from '../constants/hazards';
import type { PoleId, PoleState, TelemetryPacket } from '../types/telemetry';

export type LiveHazardKind = 'voltage' | 'fire' | 'gas' | 'environment' | 'down' | 'flood' | 'ml_anomaly' | 'offline';

export interface LiveHazard {
  id: LiveHazardKind;
  title: string;
  severity: 'critical' | 'warning';
  description: string;
  poles: PoleId[];
}

export const LIVE_HAZARDS_LABEL = 'Live hazards';
export const LOGGED_ALERTS_LABEL = 'Open logged alerts';

interface LiveHazardInput {
  uids: PoleId[];
  latestByNode: Record<number, TelemetryPacket | null>;
  poleStateMap: Record<number, PoleState>;
  /** Per-node water warning depth in cm, where calibrated */
  thresholds?: Record<number, number | null>;
  /** Poles whose voltage emergency is latched until acknowledged, even if they went quiet */
  latchedVoltagePoles?: PoleId[];
  /** Poles whose fire emergency is latched until acknowledged, even if they went quiet */
  latchedFirePoles?: PoleId[];
}

export function collectLiveHazards({ uids, latestByNode, poleStateMap, thresholds, latchedVoltagePoles = [], latchedFirePoles = [] }: LiveHazardInput): LiveHazard[] {
  const voltage: PoleId[] = [];
  const fire: PoleId[] = [];
  const gas: PoleId[] = [];
  const environment: PoleId[] = [];
  const down: PoleId[] = [];
  const flood: PoleId[] = [];
  const anomaly: PoleId[] = [];
  const offline: PoleId[] = [];

  for (const uid of uids) {
    const pkt = latestByNode[uid];
    const st = poleStateMap[uid];
    if (latchedVoltagePoles.includes(uid)) voltage.push(uid);
    if (latchedFirePoles.includes(uid)) fire.push(uid);
    if (!st || st.isOffline) {
      offline.push(uid);
      continue;
    }
    if (!pkt) continue;
    if (st.isDown) down.push(uid);
    if (!voltage.includes(uid) && (pkt.voltage ?? 0) > VOLTAGE_ALARM_V) voltage.push(uid);
    if (!fire.includes(uid) && ((pkt.temperature ?? 0) >= FIRE_TEMPERATURE_ALARM_C || (pkt.fire_combustion_index ?? 0) >= FIRE_COMBUSTION_ALARM_INDEX)) fire.push(uid);
    if ((pkt.mq7 ?? 0) > MQ7_CO_ALARM_PPM) gas.push(uid);
    if (
      ((pkt.temperature ?? 0) > TEMPERATURE_WARNING_C && (pkt.temperature ?? 0) < FIRE_TEMPERATURE_ALARM_C)
      || (pkt.humidity ?? 0) > HUMIDITY_WARNING_PCT
    ) environment.push(uid);
    if ((pkt.mq135 ?? 0) > MQ135_AIR_QUALITY_ALARM_PPM || (pkt.mq136 ?? 0) > MQ136_H2S_ALARM_PPM) environment.push(uid);
    if (pkt.water_depth !== null && pkt.water_depth !== undefined && pkt.water_depth >= (thresholds?.[uid] ?? DEFAULT_FLOOD_WARNING_CM)) flood.push(uid);
    if (pkt.is_ml_anomaly) anomaly.push(uid);
  }

  const list: LiveHazard[] = [];
  if (voltage.length) {
    list.push({ id: 'voltage', title: `Voltage hazard (above ${VOLTAGE_ALARM_V} V)`, severity: 'critical', description: 'Voltage detected at the node. Keep clear and isolate power.', poles: voltage });
  }
  if (fire.length) {
    list.push({ id: 'fire', title: 'Fire and combustion emergency', severity: 'critical', description: 'Thermal or gas readings crossed the fire emergency threshold.', poles: fire });
  }
  if (gas.length) {
    list.push({ id: 'gas', title: 'Toxic gas hazard', severity: 'critical', description: `Carbon monoxide exceeded ${MQ7_CO_ALARM_PPM} ppm. Keep clear and investigate.`, poles: gas });
  }
  if (environment.length) {
    list.push({ id: 'environment', title: 'Environmental threshold exceeded', severity: 'warning', description: 'Temperature, humidity or air-quality readings exceeded a warning limit.', poles: [...new Set(environment)] });
  }
  if (down.length) {
    list.push({ id: 'down', title: 'Node tilted or fallen', severity: 'critical', description: 'The tilt switch or tilt angle shows the pole is no longer upright.', poles: down });
  }
  if (flood.length) {
    list.push({ id: 'flood', title: 'Water level high', severity: 'warning', description: 'Water depth reached the warning limit.', poles: flood });
  }
  if (anomaly.length) {
    list.push({ id: 'ml_anomaly', title: 'Unusual sensor pattern', severity: 'warning', description: 'The anomaly model flagged readings that do not match normal behaviour.', poles: anomaly });
  }
  if (offline.length) {
    list.push({ id: 'offline', title: 'Node not reporting', severity: 'warning', description: `No data for more than ${OFFLINE_AFTER_SEC} seconds. Check power and radio range.`, poles: offline });
  }
  return list;
}

/** One hazard per pole and kind, the number shown wherever "live hazards" are counted. */
export const countLiveHazards = (hazards: LiveHazard[]): number => hazards.reduce((sum, h) => sum + h.poles.length, 0);
