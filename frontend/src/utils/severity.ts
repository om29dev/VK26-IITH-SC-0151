import { DEFAULT_FLOOD_WARNING_CM, VOLTAGE_ALARM_V } from '../constants/hazards';
import type { TelemetryPacket } from '../types/telemetry';

export type MetricSeverity = 'normal' | 'warning' | 'critical' | 'offline';

export const SEVERITY_COLORS: Record<MetricSeverity, { text: string; bg: string; border: string; dot: string }> = {
  normal: { text: '#15803d', bg: '#dcfce7', border: '#86efac', dot: '#22c55e' },
  warning: { text: '#c2410c', bg: '#ffedd5', border: '#fdba74', dot: '#f59e0b' },
  critical: { text: '#b91c1c', bg: '#fee2e2', border: '#fca5a5', dot: '#dc2626' },
  offline: { text: '#64748b', bg: '#f1f5f9', border: '#cbd5e1', dot: '#94a3b8' },
};

export function numOrZero(pkt: TelemetryPacket | null | undefined, key: keyof TelemetryPacket): number {
  if (!pkt) return 0;
  const v = pkt[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function waterDepthSeverity(depth: number, limitCm?: number | null): MetricSeverity {
  const limit = limitCm ?? DEFAULT_FLOOD_WARNING_CM;
  if (depth >= limit) return 'critical';
  if (depth >= limit * 0.75) return 'warning';
  return 'normal';
}

export function voltageSeverity(voltage: number): MetricSeverity {
  if (voltage > VOLTAGE_ALARM_V) return 'critical';
  if (voltage > 0) return 'warning';
  return 'normal';
}

export function riseRateSeverity(rate: number): MetricSeverity {
  if (rate >= 2.0) return 'critical';
  if (rate >= 0.5) return 'warning';
  return 'normal';
}

export function echoConfidenceSeverity(pct: number): MetricSeverity {
  if (pct >= 70) return 'normal';
  if (pct >= 40) return 'warning';
  return 'critical';
}

export function batteryPctSeverity(pct: number): MetricSeverity {
  if (pct > 40) return 'normal';
  if (pct >= 20) return 'warning';
  return 'critical';
}

export function batteryVoltSeverity(v: number): MetricSeverity {
  if (v > 3.75) return 'normal';
  if (v >= 3.55) return 'warning';
  return 'critical';
}

export function spikesSeverity(spikes: number): MetricSeverity {
  if (spikes > 20) return 'critical';
  if (spikes >= 6) return 'warning';
  return 'normal';
}

export function structureSeverity(isUpright: boolean | null | undefined): MetricSeverity {
  return isUpright === false ? 'critical' : 'normal';
}

export function formatUptime(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '0s';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}
