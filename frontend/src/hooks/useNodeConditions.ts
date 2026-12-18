import { useMemo } from 'react';
import type { PoleState, WebSocketFloodForecast } from '../types/telemetry';
import { classifyPole, type PoleConditionInfo } from './useNirikshaStatus';
import { OFFLINE_STATE, type LatestByNode } from './useHazardDetection';
import type { PoleMapStatus } from '../components/map/LeafletPoleMap';
import { CONDITION_STYLE } from '../theme/tokens';

import { useNodes } from '../state/nodes';

export function useNodeConditions(
  uids: number[],
  latestByNode: LatestByNode,
  states: Record<number, PoleState>,
  forecasts: Partial<Record<number, WebSocketFloodForecast>>,
  thresholds: Record<number, number | null>
): Record<number, PoleConditionInfo> {
  const nodes = useNodes();
  const out: Record<number, PoleConditionInfo> = {};
  for (const id of uids) {
    const node = nodes.find((n) => n.uid === id);
    out[id] = classifyPole(id, latestByNode[id] ?? null, states[id] ?? OFFLINE_STATE, forecasts[id], thresholds[id] ?? null, node?.sensors);
  }
  return out;
}

/** Marker state per node. Stable between packets so markers are not rebuilt each time. */
export function useMapStatus(conditions: Record<number, PoleConditionInfo>): Record<number, PoleMapStatus> {
  const key = JSON.stringify(
    Object.entries(conditions).map(([id, info]) => [
      Number(id),
      info.condition,
      info.condition === 'warning' || info.condition === 'critical' ? (info.reasons[0] ?? CONDITION_STYLE[info.condition].label) : null
    ])
  );
  return useMemo(() => {
    const out: Record<number, PoleMapStatus> = {};
    for (const [id, condition, hazard] of JSON.parse(key) as [number, string, string | null][]) {
      // Drop live numbers from the label, otherwise every packet redraws the marker
      out[id] = { online: condition !== 'offline', hazard: hazard?.replace(/ [\d.]+ (V|cm)\b.*/, '') ?? null };
    }
    return out;
  }, [key]);
}
