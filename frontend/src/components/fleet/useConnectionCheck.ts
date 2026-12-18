import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, API_BASE } from '../../api/client';
import { nodeLabel } from '../../state/nodes';

const TIMEOUT_MS = 4000;

export type DiagLevel = 'ok' | 'warn' | 'bad';

export interface DiagLine {
  level: DiagLevel;
  text: string;
}

export interface ConnectionReport {
  checkedAt: Date;
  lines: DiagLine[];
}

interface PortsStatus {
  current_port: string | null;
  is_connected: boolean;
  last_error?: string;
}

interface MqttStatus {
  enabled: boolean;
  connected: boolean;
  host: string;
  port: number;
  last_error?: string;
}

const fetchJson = async <T,>(path: string, signal: AbortSignal): Promise<T> => {
  const res = await apiFetch(`${path}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
};

/**
 * Asks the backend for the state of both ingestion links (serial bridge to the root hub,
 * and the MQTT broker) and combines it with this pole's own packet age. Read-only: it
 * changes no configuration, and the WebSocket stream keeps its own reconnect loop.
 */
export const useConnectionCheck = (poleId: number, secondsSince: number | null, hasPacket: boolean) => {
  const [checking, setChecking] = useState(false);
  const [report, setReport] = useState<ConnectionReport | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const run = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    setChecking(true);

    const lines: DiagLine[] = [];
    try {
      const [ports, mqtt] = await Promise.allSettled([
        fetchJson<PortsStatus>('/api/ports', ctrl.signal),
        fetchJson<MqttStatus>('/api/mqtt', ctrl.signal)
      ]);

      if (ports.status === 'rejected' && mqtt.status === 'rejected') {
        lines.push({ level: 'bad', text: `Backend unreachable at ${API_BASE.replace('http://', '')}` });
      } else {
        if (ports.status === 'fulfilled') {
          const p = ports.value;
          lines.push(
            p.is_connected
              ? { level: 'ok', text: `Serial bridge open on ${p.current_port ?? 'auto-detected port'}` }
              : { level: 'bad', text: `Serial bridge closed${p.current_port ? ` (${p.current_port})` : ''}${p.last_error ? `: ${p.last_error}` : ''}` }
          );
        }
        if (mqtt.status === 'fulfilled' && mqtt.value.enabled) {
          const m = mqtt.value;
          lines.push(
            m.connected
              ? { level: 'ok', text: `MQTT broker connected (${m.host}:${m.port})` }
              : { level: 'warn', text: `MQTT broker unreachable (${m.host}:${m.port})` }
          );
        }
      }

      if (!hasPacket) {
        lines.push({ level: 'bad', text: `No packets received from ${nodeLabel(poleId)} yet` });
      } else if (secondsSince !== null && secondsSince > 7) {
        lines.push({ level: 'warn', text: `${nodeLabel(poleId)} silent for ${secondsSince} s: check node power and mesh range` });
      } else {
        lines.push({ level: 'ok', text: `${nodeLabel(poleId)} packets arriving` });
      }

      setReport({ checkedAt: new Date(), lines });
    } finally {
      window.clearTimeout(timer);
      if (abortRef.current === ctrl) setChecking(false);
    }
  }, [poleId, secondsSince, hasPacket]);

  return { checking, report, run, clear: () => setReport(null) };
};
