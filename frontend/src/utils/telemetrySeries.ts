import type { TelemetryPacket } from '../types/telemetry';

/** Keeps the newest `perPole` packets of every pole, so a busy pole cannot push the others out. */
export function trimPerPole(packets: TelemetryPacket[], perPole: number): TelemetryPacket[] {
  const counts = new Map<number, number>();
  const keep: TelemetryPacket[] = [];
  for (let i = packets.length - 1; i >= 0; i -= 1) {
    const n = (counts.get(packets[i].pole_id) ?? 0) + 1;
    counts.set(packets[i].pole_id, n);
    if (n <= perPole) keep.push(packets[i]);
  }
  return keep.reverse();
}

export interface PairedSample {
  timestamp: number;
  a: TelemetryPacket | null;
  b: TelemetryPacket | null;
}

/**
 * Lines up two poles on a shared time axis. Poles never report at the same
 * instant, so packets are grouped into windows rather than matched exactly.
 */
export function pairByTime(packets: TelemetryPacket[], poleA: number, poleB: number, windowSeconds: number): PairedSample[] {
  const buckets = new Map<number, PairedSample>();
  for (const pkt of packets) {
    if (pkt.pole_id !== poleA && pkt.pole_id !== poleB) continue;
    const timestamp = Math.floor(pkt.timestamp / windowSeconds) * windowSeconds;
    const sample = buckets.get(timestamp) ?? { timestamp, a: null, b: null };
    if (pkt.pole_id === poleA) sample.a = pkt;
    if (pkt.pole_id === poleB) sample.b = pkt;
    buckets.set(timestamp, sample);
  }
  return [...buckets.values()].sort((x, y) => x.timestamp - y.timestamp);
}
