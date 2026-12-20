import { useState, useEffect } from 'react';
import type { TelemetryPacket, PoleState } from '../types/telemetry';
import { OFFLINE_AFTER_SEC, TILT_ALARM_DEG, VOLTAGE_ALARM_V } from '../constants/hazards';
import { isTilted } from '../utils/tilt';
import { useNodes } from '../state/nodes';
import { isSimulationPaused } from '../simulation/simEngine';

export type LatestByNode = Record<number, TelemetryPacket | null>;

export const OFFLINE_STATE: PoleState = { isDown: false, isOffline: true, secondsSince: null };

export function useHazardDetection(latestByNode: LatestByNode, uids: number[]) {
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(() => Date.now() / 1000);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTimeSec(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, []);

  const nodes = useNodes();
  const poleStateMap: Record<number, PoleState> = {};
  for (const id of uids) {
    const pkt = latestByNode[id];
    const node = nodes.find((n) => n.uid === id);
    let bestTs = pkt?.timestamp ?? null;

    // A gateway forwards relay packets: if any relay on its network is reporting, the gateway is alive
    if (node?.role === 'gateway') {
      for (const peer of nodes) {
        if (peer.network === node.network && peer.uid !== id) {
          const peerTs = latestByNode[peer.uid]?.timestamp;
          if (peerTs !== undefined && (bestTs === null || peerTs > bestTs)) {
            bestTs = peerTs;
          }
        }
      }
    }

    if (bestTs === null) {
      poleStateMap[id] = OFFLINE_STATE;
      continue;
    }
    // In the paused browser demo the last frame stays current instead of ageing out.
    const secondsSince = isSimulationPaused() ? 0 : Math.max(0, Math.round(currentTimeSec - bestTs));
    const hasSensors = node ? node.sensors.length > 0 : true;
    poleStateMap[id] = {
      isDown: hasSensors && pkt
        ? isTilted(pkt) || (typeof pkt.tilt_angle === 'number' && pkt.tilt_angle >= TILT_ALARM_DEG)
        : false,
      isOffline: secondsSince > OFFLINE_AFTER_SEC,
      secondsSince
    };
  }

  const reporting = uids.filter((id) => !poleStateMap[id].isOffline);
  const downPoles = uids.filter((id) => poleStateMap[id].isDown);
  const offlinePoles = uids.filter((id) => poleStateMap[id].isOffline);
  const voltageHazardPoles = reporting.filter((id) => (latestByNode[id]?.voltage ?? 0) > VOLTAGE_ALARM_V);
  const mlAnomalyPoles = reporting.filter((id) => latestByNode[id]?.is_ml_anomaly === true);

  return {
    poleStateMap,
    downPoles,
    offlinePoles,
    voltageHazardPoles,
    isVoltageEmergency: voltageHazardPoles.length > 0,
    mlAnomalyPoles
  };
}
