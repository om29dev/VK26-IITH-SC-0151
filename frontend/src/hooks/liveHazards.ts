/**
 * Live hazards: what the newest telemetry says right now, before anyone has
 * logged or acknowledged anything. The dashboard banner, the alerts page and
 * the header all count from this one list, so their numbers always agree.
 * Logged alerts (the database incident log) are a separate count.
 */
import { DEFAULT_FLOOD_WARNING_CM, OFFLINE_AFTER_SEC, VOLTAGE_ALARM_V } from '../constants/hazards';
import type { PoleId, PoleState, TelemetryPacket } from '../types/telemetry';

export type LiveHazardKind = 'voltage' | 'down' | 'flood' | 'ml_anomaly' | 'offline';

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
}

export function collectLiveHazards({ uids, latestByNode, poleStateMap, thresholds, latchedVoltagePoles = [] }: LiveHazardInput): LiveHazard[] {
  const voltage: PoleId[] = [];
  const down: PoleId[] = [];
  const flood: PoleId[] = [];
  const anomaly: PoleId[] = [];
  const offline: PoleId[] = [];

  for (const uid of uids) {
    const pkt = latestByNode[uid];
    const st = poleStateMap[uid];
    if (latchedVoltagePoles.includes(uid)) voltage.push(uid);
    if (!st || st.isOffline) {
      offline.push(uid);
      continue;
    }
    if (!pkt) continue;
    if (st.isDown) down.push(uid);
    if (!voltage.includes(uid) && (pkt.voltage ?? 0) > VOLTAGE_ALARM_V) voltage.push(uid);
    if (pkt.water_depth !== null && pkt.water_depth !== undefined && pkt.water_depth >= (thresholds?.[uid] ?? DEFAULT_FLOOD_WARNING_CM)) flood.push(uid);
    if (pkt.is_ml_anomaly) anomaly.push(uid);
  }

  const list: LiveHazard[] = [];
  if (voltage.length) {
    list.push({ id: 'voltage', title: `Voltage hazard (above ${VOLTAGE_ALARM_V} V)`, severity: 'critical', description: 'Voltage detected at the node. Keep clear and isolate power.', poles: voltage });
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
