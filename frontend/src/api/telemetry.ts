/** Query building for the telemetry history and export endpoints. */
import type { PoleId } from '../types/telemetry';
import { apiUrl, type QueryValue } from './client';

export interface TelemetryFilter {
  poleId?: PoleId | 'all';
  upright?: 'all' | 'upright' | 'tilted';
  /** Free text, matched by the server */
  q?: string;
  /** ISO 8601 */
  start?: string | null;
  end?: string | null;
}

/** A datetime-local value (browser time zone) as ISO 8601, or null when empty or invalid. */
export function localInputToIso(value: string): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** An instant as a datetime-local value in the browser's time zone. */
export function isoToLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Explains why a start and end cannot be used together, or null when they can. */
export function rangeProblem(startLocal: string, endLocal: string): string | null {
  if (startLocal && !localInputToIso(startLocal)) return 'The start date is not a valid date.';
  if (endLocal && !localInputToIso(endLocal)) return 'The end date is not a valid date.';
  if (startLocal && endLocal && Date.parse(startLocal) > Date.parse(endLocal)) return 'The start must be before the end.';
  return null;
}

export function telemetryFilterQuery({ poleId = 'all', upright = 'all', q, start, end }: TelemetryFilter): Record<string, QueryValue> {
  return {
    pole_id: poleId === 'all' ? undefined : poleId,
    is_upright: upright === 'all' ? undefined : upright === 'upright',
    q: q?.trim() || undefined,
    start: start || undefined,
    end: end || undefined
  };
}

/** Streamed CSV of every matching row; the server applies no row cap. */
export const telemetryExportUrl = (filter: TelemetryFilter): string => apiUrl('/api/telemetry/export', telemetryFilterQuery(filter));
