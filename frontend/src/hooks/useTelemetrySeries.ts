import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import type { PoleId, TelemetryPacket } from '../types/telemetry';
import { fromWireList } from '../utils/wire';

const REFRESH_MS = 60000;

/** Stored readings for one node over the last `minutes`, refreshed every minute. `loadedAt` marks "now". */
export function useTelemetrySeries(poleId: PoleId, minutes: number): { packets: TelemetryPacket[]; loadedAt: number } {
  const key = `${poleId}:${minutes}`;
  const [loaded, setLoaded] = useState<{ key: string; packets: TelemetryPacket[]; loadedAt: number }>(() => ({ key, packets: [], loadedAt: Date.now() }));

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const since = Date.now() / 1000 - minutes * 60;
      let packets: TelemetryPacket[] = [];
      try {
        const res = await apiFetch(`/api/telemetry/series?pole_id=${poleId}&since_timestamp=${since}&points=240`);
        const json = await res.json();
        if (Array.isArray(json.data)) packets = fromWireList(json.data);
      } catch {
        // backend offline
      }
      if (!cancelled) setLoaded({ key, packets, loadedAt: Date.now() });
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [key, poleId, minutes]);

  // Readings of the previously selected node are never shown under this one
  return { packets: loaded.key === key ? loaded.packets : [], loadedAt: loaded.loadedAt };
}
