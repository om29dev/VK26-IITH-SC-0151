import { useEffect, useMemo, useRef, useState } from 'react';
import type { PoleId, PoleState, TelemetryPacket, WebSocketFloodForecast } from '../types/telemetry';
import type { PoleCondition } from '../theme/tokens';
import { DEFAULT_FLOOD_WARNING_CM, VOLTAGE_ALARM_V } from '../constants/hazards';
import { apiFetch } from '../api/client';
import { useNodes } from '../state/nodes';
import { subscribeSettingsSync } from '../state/settingsSync';


export const RAPID_RISE_CM_PER_MIN = 0.5;

export interface PoleConditionInfo {
  condition: PoleCondition;
  reasons: string[];
  /** Measured water depth, or null when the pole has no connected depth sensor */
  depthCm: number | null;
}

export const hasDepthSensor = (pkt: TelemetryPacket | null): boolean => {
  if (!pkt) return false;
  const entry = pkt.sensors?.water_depth;
  if (entry) return entry.status === 'CONNECTED' && entry.val !== null;
  return pkt.water_depth !== null && pkt.water_depth !== undefined;
};

export function classifyPole(
  _poleId: PoleId,
  pkt: TelemetryPacket | null,
  state: PoleState,
  forecast: WebSocketFloodForecast | undefined,
  thresholdCm: number | null,
  sensors?: string[]
): PoleConditionInfo {
  if (state.isOffline) {
    return { condition: 'offline', reasons: [pkt ? `No data for ${state.secondsSince ?? '?'} s` : 'No telemetry received'], depthCm: null };
  }

  // Gateway or uninstrumented node: online health only, no sensor hazards or ML anomalies
  if (sensors && sensors.length === 0) {
    return { condition: 'normal', reasons: [], depthCm: null };
  }

  if (!pkt) {
    return { condition: 'offline', reasons: ['No telemetry received'], depthCm: null };
  }

  const depthCm = hasDepthSensor(pkt) ? (pkt?.water_depth ?? null) : null;
  const critical: string[] = [];
  const warning: string[] = [];
  if (state.isDown) critical.push('Pole tilted / fallen');
  if ((pkt.voltage ?? 0) > VOLTAGE_ALARM_V) critical.push(`Voltage ${pkt.voltage?.toFixed(1)} V`);
  const floodLimit = thresholdCm ?? DEFAULT_FLOOD_WARNING_CM;
  if (depthCm !== null && depthCm >= floodLimit) warning.push(`Water at ${depthCm.toFixed(1)} cm, limit ${floodLimit} cm`);

  if (pkt.is_ml_anomaly) warning.push('ML anomaly');
  if (typeof pkt.battery_pct === 'number' && pkt.battery_pct < 20) warning.push(`Low battery (${pkt.battery_pct}%)`);
  if (forecast?.status === 'MODEL_READY') {
    const peak = Math.max(...(['5', '10', '15'] as const).map((h) => forecast.horizons[h] ?? -Infinity));
    if (thresholdCm !== null && Number.isFinite(peak) && peak >= thresholdCm) warning.push(`Forecast reaches ${thresholdCm} cm limit`);
    if ((forecast.rise_rate_cm_per_minute ?? 0) >= RAPID_RISE_CM_PER_MIN) warning.push('Water rising fast');
  }

  if (critical.length) return { condition: 'critical', reasons: critical, depthCm };
  if (warning.length) return { condition: 'warning', reasons: warning, depthCm };
  return { condition: 'normal', reasons: [], depthCm };
}

/** Warning threshold in force for each pole: its own, else the one set for all poles. */
export function useSiteThresholds(refreshMs = 30000): Record<number, number | null> {
  const nodes = useNodes();
  const [own, setOwn] = useState<Record<number, number | null>>({});
  const [forAll, setForAll] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await apiFetch(`/api/forecast/thresholds`);
        if (!res.ok) return;
        const json = await res.json();
        if (cancelled) return;
        if (json.pole_thresholds_cm) setOwn(json.pole_thresholds_cm);
        setForAll(json.default_threshold_cm ?? null);
      } catch {
        // backend offline: keep the last known thresholds
      }
    };
    load();
    const timer = window.setInterval(load, refreshMs);
    const unsub = subscribeSettingsSync((event) => {
      if (event.type !== 'THRESHOLDS_CHANGED') return;
      if (event.pole_thresholds_cm) {
        const next: Record<number, number | null> = {};
        for (const [k, v] of Object.entries(event.pole_thresholds_cm)) {
          next[Number(k)] = v ?? null;
        }
        setOwn(next);
      }
      if ('default_threshold_cm' in event) {
        setForAll(event.default_threshold_cm ?? null);
      }
    });
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      unsub();
    };
  }, [refreshMs]);
  return useMemo(() => {
    if (forAll === null) return own;
    return { ...own, ...Object.fromEntries(nodes.map((n) => [n.uid, own[n.uid] ?? forAll])) };
  }, [own, forAll, nodes]);
}

/** PostgreSQL pool status from the backend; null until the first answer. */
export function useDatabaseConnected(refreshMs = 20000): boolean | null {
  const [connected, setConnected] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await apiFetch(`/api/telemetry/db-config`);
        const json = await res.json();
        if (!cancelled) setConnected(Boolean(json.connected));
      } catch {
        if (!cancelled) setConnected(null);
      }
    };
    load();
    const timer = window.setInterval(load, refreshMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refreshMs]);
  return connected;
}

/**
 * Samples a live value at a fixed interval so KPI cards can draw a trend.
 * Only real observations are kept; null values are skipped.
 */
export function useRollingSample(value: number | null, intervalMs = 15000, maxSamples = 40): number[] {
  const latest = useRef<number | null>(value);
  useEffect(() => {
    latest.current = value;
  }, [value]);
  const [samples, setSamples] = useState<number[]>([]);
  useEffect(() => {
    const take = () => {
      const v = latest.current;
      if (v === null || !Number.isFinite(v)) return;
      setSamples((prev) => [...prev, v].slice(-maxSamples));
    };
    const first = window.setTimeout(take, 1500);
    const timer = window.setInterval(take, intervalMs);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [intervalMs, maxSamples]);
  return samples;
}
