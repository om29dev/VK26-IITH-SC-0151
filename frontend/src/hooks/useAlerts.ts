import { useState, useEffect, useCallback } from 'react';
import type { AlertWorkflowStatus, PersistentAlert, PoleId } from '../types/telemetry';
import { apiFetch } from '../api/client';
import { operatorName as signedInName } from '../state/session';

/** The alert events the backend pushes over the WebSocket. */
export interface AlertSocketEvent {
  type?: string;
  alert?: PersistentAlert;
  pole_id?: number;
}

export function useAlerts() {
  const [alerts, setAlerts] = useState<PersistentAlert[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const fetchAlerts = useCallback(async () => {
    try {
      setIsLoading(true);
      const res = await apiFetch(`/api/alerts?limit=250`);
      const json = await res.json();
      if (json.alerts && Array.isArray(json.alerts)) {
        setAlerts(json.alerts);
      }
    } catch (err) {
      console.warn('Could not fetch alerts from database', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const assignAlert = useCallback(async (alertId: number, assignedTo: string, notes?: string) => {
    try {
      const res = await apiFetch(`/api/alerts/${alertId}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigned_to: assignedTo, notes }),
      });
      const json = await res.json();
      if (json.status === 'success' && json.alert) {
        setAlerts((prev) => prev.map((a) => (a.id === alertId ? { ...a, ...json.alert } : a)));
      }
    } catch (err) {
      console.error('Failed to assign alert', err);
    }
  }, []);

  const updateAlertStatus = useCallback(
    async (alertId: number, status: AlertWorkflowStatus, operator?: string, notes?: string) => {
      try {
        const res = await apiFetch(`/api/alerts/${alertId}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status, operator, notes }),
        });
        const json = await res.json();
        if (json.status === 'success' && json.alert) {
          setAlerts((prev) => prev.map((a) => (a.id === alertId ? { ...a, ...json.alert } : a)));
        }
      } catch (err) {
        console.error('Failed to update alert status', err);
      }
    },
    []
  );

  const resolveAlert = useCallback(async (alertId: number, operatorName: string = signedInName()) => {
    try {
      const res = await apiFetch(`/api/alerts/${alertId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolved_by: operatorName }),
      });
      const json = await res.json();
      if (json.status === 'success' && json.alert) {
        setAlerts((prev) => prev.map((a) => (a.id === alertId ? { ...a, ...json.alert } : a)));
      }
    } catch (err) {
      console.error('Failed to resolve alert', err);
    }
  }, []);

  const resolveSelectedAlerts = useCallback(async (alertIds: number[], operatorName: string = signedInName()) => {
    if (!alertIds || alertIds.length === 0) return;
    try {
      const res = await apiFetch(`/api/alerts/resolve-multiple`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alert_ids: alertIds, resolved_by: operatorName }),
      });
      const json = await res.json();
      if (json.status === 'success' && json.resolved_alerts) {
        const idSet = new Set(alertIds);
        const resolvedMap = new Map<number, PersistentAlert>(
          json.resolved_alerts.map((a: PersistentAlert) => [a.id, a])
        );
        setAlerts((prev) =>
          prev.map((a) => (idSet.has(a.id) ? resolvedMap.get(a.id) || { ...a, status: 'RESOLVED' } : a))
        );
      }
    } catch (err) {
      console.error('Failed to resolve selected alerts', err);
    }
  }, []);

  const resolveAllAlerts = useCallback(async (poleId?: PoleId, operatorName: string = signedInName()) => {
    try {
      const res = await apiFetch('/api/alerts/resolve-all', {
        method: 'POST',
        query: { pole_id: poleId },
        json: { resolved_by: operatorName },
      });
      const json = await res.json();
      if (json.status === 'success') {
        const nowIso = new Date().toISOString();
        setAlerts((prev) =>
          prev.map((a) => {
            if (poleId && a.pole_id !== poleId) return a;
            return { ...a, status: 'RESOLVED', resolved_at: nowIso, resolved_by: operatorName };
          })
        );
      }
    } catch (err) {
      console.error('Failed to resolve all alerts', err);
    }
  }, []);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- marks the list as loading on first fetch
    fetchAlerts();
  }, [fetchAlerts]);

  useEffect(() => {
    const timer = setInterval(fetchAlerts, 10000);
    return () => clearInterval(timer);
  }, [fetchAlerts]);

  const handleWsAlertEvent = useCallback((eventData: AlertSocketEvent) => {
    if (!eventData || !eventData.type) return;

    if (eventData.type === 'STREAM_CHANGED') {
      setAlerts([]);
      fetchAlerts();
    } else if (eventData.type === 'NEW_ALERT' && eventData.alert) {
      const incoming = eventData.alert;
      setAlerts((prev) => {
        const exists = prev.some((a) => a.id === incoming.id);
        return exists ? prev.map((a) => (a.id === incoming.id ? incoming : a)) : [incoming, ...prev];
      });
    } else if ((eventData.type === 'ALERT_RESOLVED' || eventData.type === 'ALERT_UPDATED') && eventData.alert) {
      const updated = eventData.alert;
      setAlerts((prev) => prev.map((a) => (a.id === updated.id ? { ...a, ...updated } : a)));
    } else if (eventData.type === 'ALL_ALERTS_RESOLVED') {
      const targetPole = eventData.pole_id;
      const nowIso = new Date().toISOString();
      setAlerts((prev) =>
        prev.map((a) => {
          if (targetPole && a.pole_id !== targetPole) return a;
          return { ...a, status: 'RESOLVED', resolved_at: nowIso, resolved_by: signedInName() };
        })
      );
    } else if (eventData.type === 'ALERTS_CLEARED' || eventData.type === 'TELEMETRY_RESET') {
      setAlerts([]);
    }
  }, [fetchAlerts]);

  const unresolvedAlerts = alerts.filter((a) => a.status !== 'RESOLVED');
  const resolvedAlerts = alerts.filter((a) => a.status === 'RESOLVED');

  return {
    alerts,
    unresolvedAlerts,
    resolvedAlerts,
    unresolvedCount: unresolvedAlerts.length,
    isLoading,
    fetchAlerts,
    assignAlert,
    updateAlertStatus,
    resolveAlert,
    resolveSelectedAlerts,
    resolveAllAlerts,
    handleWsAlertEvent,
  };
}
