import type { PersistentAlert, PoleId } from '../types/telemetry';

/** Alerts raised inside the window, for one node or all of them. */
export const alertsInWindow = (alerts: PersistentAlert[], startMs: number, endMs: number, pole: PoleId | 'all') =>
  alerts.filter((a) => {
    const t = Date.parse(a.triggered_at);
    return Number.isFinite(t) && t >= startMs && t <= endMs && (pole === 'all' || a.pole_id === pole);
  });

/** A blank warning limit means "use the default"; anything else must be a depth above zero. */
export const parseThreshold = (raw: string): number | null | 'invalid' => {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : 'invalid';
};
