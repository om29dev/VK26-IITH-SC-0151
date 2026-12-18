import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client';
import type { NodeInfo } from '../state/nodes';

const POLL_MS = 3000;

/** Street addresses by node uid. The backend resolves them one at a time, so this polls until none are pending. */
export function useNodeAddresses(nodes: NodeInfo[]): Record<number, string> {
  const [addresses, setAddresses] = useState<Record<number, string>>({});
  // Only a moved, added or removed node needs asking again
  const positions = nodes.map((n) => `${n.uid}:${n.lat}:${n.lng}`).join('|');

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await apiFetch(`/api/nodes/addresses`);
        if (!res.ok) return;
        const json = await res.json();
        if (cancelled) return;
        setAddresses(json.addresses ?? {});
        if (json.pending > 0) timer = setTimeout(load, POLL_MS);
      } catch {
        // backend offline
      }
    };
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [positions]);

  return addresses;
}
