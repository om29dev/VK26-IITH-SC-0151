import type { TelemetryPacket } from '../types/telemetry';

/**
 * Reads the pole structure tilt switch.
 * null means no reading is available, which is never treated as tilted.
 */
export function readTilt(pkt: TelemetryPacket | null | undefined): boolean | null {
  if (!pkt) return null;
  const upright = typeof pkt.is_upright === 'boolean' ? pkt.is_upright : null;
  if (upright === false) return true;
  return upright === null ? null : false;
}

export const isTilted = (pkt: TelemetryPacket | null | undefined): boolean => readTilt(pkt) === true;

export const tiltSwitchText = (pkt: TelemetryPacket | null): string =>
  typeof pkt?.is_upright === 'boolean' ? (pkt.is_upright ? 'Upright' : 'Tilted') : '0';
