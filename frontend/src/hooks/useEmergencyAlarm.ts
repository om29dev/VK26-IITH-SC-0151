import { useCallback, useEffect, useRef, useState } from 'react';
import type { PoleId, TelemetryPacket } from '../types/telemetry';
import {
  FIRE_COMBUSTION_ALARM_INDEX,
  FIRE_TEMPERATURE_ALARM_C,
  OFFLINE_AFTER_SEC,
  TILT_ALARM_DEG,
  VOLTAGE_ALARM_V
} from '../constants/hazards';
import { readTilt } from '../utils/tilt';
import { isSimulationPaused } from '../simulation/simEngine';
import type { LatestByNode } from './useHazardDetection';

export type EmergencyKind = 'voltage' | 'tilt' | 'fire';

export interface Emergency {
  key: string;
  poleId: PoleId;
  kind: EmergencyKind;
  /** Last dangerous value for this hazard */
  value: number | null;
  acknowledged: boolean;
  signalLost: boolean;
  /** When the pole started reporting safe again, in epoch seconds */
  safeSince: number | null;
}

export type Emergencies = Record<string, Emergency>;

/** A pole must report safe for this long before its emergency is cleared. */
export const CLEAR_HOLD_SEC = 30;

/** true = dangerous, false = safe, null = the packet says nothing about this hazard */
const readHazard = (pkt: TelemetryPacket, kind: EmergencyKind): boolean | null => {
  if (kind === 'tilt') {
    const switchState = readTilt(pkt);
    if (switchState === true || (typeof pkt.tilt_angle === 'number' && pkt.tilt_angle >= TILT_ALARM_DEG)) return true;
    return switchState;
  }
  if (kind === 'fire') {
    const temperature = pkt.temperature;
    const index = pkt.fire_combustion_index;
    if (typeof temperature !== 'number' && typeof index !== 'number') return null;
    return (typeof temperature === 'number' && temperature >= FIRE_TEMPERATURE_ALARM_C)
      || (typeof index === 'number' && index >= FIRE_COMBUSTION_ALARM_INDEX);
  }
  return typeof pkt.voltage === 'number' ? pkt.voltage > VOLTAGE_ALARM_V : null;
};

/**
 * Latches emergencies so that silence never clears one: a pole that goes quiet
 * during a hazard is at least as worrying as one still reporting it.
 */
export function reduceEmergencies(prev: Emergencies, packets: (TelemetryPacket | null)[], nowSec: number): Emergencies {
  const next: Emergencies = { ...prev };
  packets.forEach((pkt) => {
    if (!pkt) return;
    const poleId: PoleId = pkt.pole_id;
    const fresh = nowSec - pkt.timestamp <= OFFLINE_AFTER_SEC || isSimulationPaused();

    for (const kind of ['voltage', 'tilt', 'fire'] as const) {
      const key = `${poleId}:${kind}`;
      const current = next[key];
      const hazard = fresh ? readHazard(pkt, kind) : null;

      if (hazard === true) {
        next[key] = {
          key,
          poleId,
          kind,
          value: kind === 'voltage'
            ? pkt.voltage ?? null
            : kind === 'fire'
              ? pkt.temperature ?? pkt.fire_combustion_index ?? null
              : null,
          acknowledged: current?.acknowledged ?? false,
          signalLost: false,
          safeSince: null
        };
      } else if (current && hazard === false) {
        const safeSince = current.safeSince ?? nowSec;
        if (nowSec - safeSince >= CLEAR_HOLD_SEC) delete next[key];
        else next[key] = { ...current, signalLost: false, safeSince };
      } else if (current) {
        next[key] = { ...current, signalLost: !fresh, safeSince: null };
      }
    }
  });
  return next;
}

export function useEmergencyAlarm(latestByNode: LatestByNode, streamSource: string | null) {
  const [entries, setEntries] = useState<Emergencies>({});
  const packets = useRef<(TelemetryPacket | null)[]>([]);

  // Readings from one stream say nothing about another
  const [entriesStream, setEntriesStream] = useState(streamSource);
  if (entriesStream !== streamSource) {
    setEntriesStream(streamSource);
    setEntries({});
  }

  useEffect(() => {
    packets.current = Object.values(latestByNode);
    setEntries((prev) => reduceEmergencies(prev, packets.current, Date.now() / 1000));
  }, [latestByNode]);

  // Signal loss and the clear delay advance even when no packets arrive
  useEffect(() => {
    const timer = window.setInterval(() => {
      setEntries((prev) => reduceEmergencies(prev, packets.current, Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const acknowledge = useCallback(() => {
    setEntries((prev) => Object.fromEntries(Object.entries(prev).map(([k, e]) => [k, { ...e, acknowledged: true }])));
  }, []);

  const reset = useCallback(() => setEntries({}), []);

  const emergencies = Object.values(entries);
  return {
    emergencies,
    unacknowledged: emergencies.filter((e) => !e.acknowledged),
    acknowledge,
    reset
  };
}
