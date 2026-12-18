import React, { useState, useEffect } from 'react';
import { apiFetch, apiJson } from '../../api/client';
import { DEFAULT_BAUD } from '../../hooks/useWebSocketTelemetry';
import { useNodes } from '../../state/nodes';
import { subscribeSettingsSync } from '../../state/settingsSync';
import { CheckCircle2, Network, TriangleAlert } from 'lucide-react';
import { Button, Callout } from '../ui/primitives';
import { parseThreshold } from '../../utils/reporting';
import type { PortInfo } from '../../types/telemetry';
import { TelemetrySourceCard } from '../settings/TelemetrySourceCard';
import { VoltageFloodThresholdCard } from '../settings/VoltageFloodThresholdCard';
import { DatabaseMaintenanceCard } from '../settings/DatabaseMaintenanceCard';
import { AiProviderCard } from '../settings/AiProviderCard';
import { CallListView } from './CallListView';

interface SettingsViewProps {
  selectedPort: string;
  ports: PortInfo[];
  onConfigUpdate: (portName: string, baudRate: number) => void;
  onScanPorts: () => void;
  onResetData: () => void;
  onOpenSiteSetup: () => void;
  audioMuted?: boolean;
  onToggleMute?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  selectedPort,
  ports,
  onConfigUpdate,
  onScanPorts,
  onResetData,
  onOpenSiteSetup
}) => {
  const depthNodes = useNodes().filter((n) => n.sensors.includes('water_depth'));
  const [siteThresholds, setSiteThresholds] = useState<Record<number, string>>({});
  const [allThreshold, setAllThreshold] = useState<string>('');
  const [baudRate, setBaudRate] = useState<string>(String(DEFAULT_BAUD));
  const [thresholdMsg, setThresholdMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [isSavingThresholds, setIsSavingThresholds] = useState<boolean>(false);

  // Database credential settings state
  const [dbHost, setDbHost] = useState<string>('');
  const [dbPort, setDbPort] = useState<number>(5432);
  const [dbUser, setDbUser] = useState<string>('');
  const [dbPassword, setDbPassword] = useState<string>('');
  const [dbName, setDbName] = useState<string>('');
  const [dbStatusMsg, setDbStatusMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [isUpdatingDb, setIsUpdatingDb] = useState<boolean>(false);

  // Operational mode & MQTT configuration state
  const [activeInputMode, setActiveInputMode] = useState<'serial' | 'mqtt'>('serial');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [mqttHost, setMqttHost] = useState<string>('');
  const [mqttPort, setMqttPort] = useState<number>(1883);
  const [mqttTopic, setMqttTopic] = useState<string>('');
  const [mqttUser, setMqttUser] = useState<string>('');
  const [mqttPassword, setMqttPassword] = useState<string>('');
  const [mqttStatusMsg, setMqttStatusMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [isConnectingMqtt, setIsConnectingMqtt] = useState<boolean>(false);

  const handleSaveMqtt = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsConnectingMqtt(true);
    setMqttStatusMsg(null);
    try {
      const data = await apiJson<{ message?: string }>('/api/mqtt/config', {
        method: 'POST',
        json: {
          host: mqttHost.trim(),
          port: Number(mqttPort),
          topic: mqttTopic.trim(),
          username: mqttUser.trim() || null,
          password: mqttPassword.trim() || null
        }
      });
      setMqttStatusMsg({ text: data.message || `Connected to MQTT Broker [${mqttHost}:${mqttPort}]`, isError: false });
    } catch (err) {
      setMqttStatusMsg({ text: err instanceof Error ? err.message : 'Failed to configure MQTT broker', isError: true });
    } finally {
      setIsConnectingMqtt(false);
      setTimeout(() => setMqttStatusMsg(null), 4000);
    }
  };

  const handleModeChange = async (mode: 'serial' | 'mqtt') => {
    setStreamError(null);
    try {
      const res = await apiFetch(`/api/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stream: mode })
      });
      if (!res.ok) throw new Error('rejected');
      setActiveInputMode((await res.json()).stream);
    } catch {
      setStreamError('Could not switch the telemetry stream. Is the backend running?');
    }
  };

  // Fetch initial db configuration and MQTT configuration from backend
  useEffect(() => {
    apiFetch(`/api/telemetry/db-config`)
      .then((res) => res.json())
      .then((cfg) => {
        if (cfg.host) setDbHost(cfg.host);
        if (cfg.port) setDbPort(cfg.port);
        if (cfg.user) setDbUser(cfg.user);
        if (cfg.database) setDbName(cfg.database);
      })
      .catch(() => {});

    apiFetch(`/api/mqtt`)
      .then((res) => res.json())
      .then((cfg) => {
        if (cfg.host) setMqttHost(cfg.host);
        if (cfg.port) setMqttPort(cfg.port);
        if (cfg.topic) setMqttTopic(cfg.topic);
      })
      .catch(() => {});

    apiFetch('/api/ports')
      .then((res) => res.json())
      .then((cfg) => {
        if (typeof cfg?.baudrate === 'number') setBaudRate(String(cfg.baudrate));
      })
      .catch(() => {});

    apiFetch(`/api/stream`)
      .then((res) => res.json())
      .then((cfg) => {
        if (cfg.stream) setActiveInputMode(cfg.stream);
      })
      .catch(() => {});

    apiFetch(`/api/forecast/thresholds`)
      .then((res) => res.json())
      .then((cfg) => {
        const map = cfg?.pole_thresholds_cm || {};
        if (cfg?.default_threshold_cm != null) setAllThreshold(String(cfg.default_threshold_cm));
        setSiteThresholds(Object.fromEntries(Object.entries(map).filter(([, v]) => v != null).map(([k, v]) => [Number(k), String(v)])));
      })
      .catch(() => {});

    return subscribeSettingsSync((event) => {
      if (event.type === 'STREAM_CHANGED' && (event.stream === 'serial' || event.stream === 'mqtt')) {
        setActiveInputMode(event.stream);
      } else if (event.type === 'PORTS_CHANGED' && typeof event.baudrate === 'number') {
        setBaudRate(String(event.baudrate));
      } else if (event.type === 'MQTT_CHANGED') {
        if (typeof event.host === 'string') setMqttHost(event.host);
        if (typeof event.port === 'number') setMqttPort(event.port);
        if (typeof event.topic === 'string') setMqttTopic(event.topic);
      } else if (event.type === 'THRESHOLDS_CHANGED') {
        if ('default_threshold_cm' in event) {
          setAllThreshold(event.default_threshold_cm != null ? String(event.default_threshold_cm) : '');
        }
        if (event.pole_thresholds_cm) {
          setSiteThresholds(
            Object.fromEntries(
              Object.entries(event.pole_thresholds_cm)
                .filter(([, v]) => v != null)
                .map(([k, v]) => [Number(k), String(v)])
            )
          );
        }
      }
    });
  }, []);

  const handleSaveDbCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsUpdatingDb(true);
    setDbStatusMsg(null);
    try {
      // A blank password field means "keep the configured one", so it is not sent at all
      await apiJson('/api/telemetry/db-config', {
        method: 'POST',
        json: {
          host: dbHost,
          port: Number(dbPort),
          user: dbUser,
          ...(dbPassword ? { password: dbPassword } : {}),
          database: dbName
        }
      });
      setDbPassword('');
      setDbStatusMsg({ text: 'Database credentials applied & verified!', isError: false });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to connect to database';
      setDbStatusMsg({ text: msg, isError: true });
    } finally {
      setIsUpdatingDb(false);
      setTimeout(() => setDbStatusMsg(null), 5000);
    }
  };

  const handleSaveThresholds = async () => {
    setThresholdMsg(null);
    const entries = [
      { pole_id: null as number | null, label: 'All nodes', raw: allThreshold },
      ...depthNodes.map((node) => ({ pole_id: node.uid as number | null, label: `Node ${node.number}`, raw: siteThresholds[node.uid] ?? '' }))
    ];
    const limits: { pole_id: number | null; warning_threshold_cm: number | null }[] = [];
    for (const entry of entries) {
      const parsed = parseThreshold(entry.raw);
      if (parsed === 'invalid') {
        setThresholdMsg({ text: `${entry.label}: enter a depth above 0 cm, or leave it blank to use the default.`, isError: true });
        return;
      }
      limits.push({ pole_id: entry.pole_id, warning_threshold_cm: parsed });
    }
    setIsSavingThresholds(true);
    try {
      // One at a time: the backend rewrites the whole file on each save
      for (const limit of limits) {
        await apiJson('/api/forecast/thresholds', { method: 'POST', json: limit });
      }
      setThresholdMsg({ text: 'Warning limits saved.', isError: false });
    } catch (err) {
      setThresholdMsg({ text: err instanceof Error ? `Not saved: ${err.message}` : 'Not saved: the backend is not reachable.', isError: true });
    } finally {
      setIsSavingThresholds(false);
    }
  };

  return (
    <div className="nk-stack">
      {thresholdMsg && (
        <Callout
          tone={thresholdMsg.isError ? 'critical' : 'info'}
          role={thresholdMsg.isError ? 'alert' : 'status'}
          icon={thresholdMsg.isError ? <TriangleAlert size={16} aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
        >
          {thresholdMsg.text}
        </Callout>
      )}

      <div className="nk-card nk-toolbar">
        <div>
          <h3 style={{ fontSize: '15px', fontWeight: 700, margin: 0 }}>Site setup</h3>
          <span className="nk-muted" style={{ fontSize: '12px' }}>Networks, node placement and fitted sensors</span>
        </div>
        <Button onClick={onOpenSiteSetup} icon={<Network size={14} aria-hidden="true" />}>
          Open site setup
        </Button>
      </div>

      <CallListView />

      <div className="nk-grid-2">
        {/* Card 1: Input source */}
        <TelemetrySourceCard
          selectedPort={selectedPort}
          ports={ports}
          activeInputMode={activeInputMode}
          setActiveInputMode={handleModeChange}
          streamError={streamError}
          onConfigUpdate={onConfigUpdate}
          onScanPorts={onScanPorts}
          baudRate={baudRate}
          setBaudRate={setBaudRate}
          mqttHost={mqttHost}
          setMqttHost={setMqttHost}
          mqttPort={mqttPort}
          setMqttPort={setMqttPort}
          mqttTopic={mqttTopic}
          setMqttTopic={setMqttTopic}
          mqttUser={mqttUser}
          setMqttUser={setMqttUser}
          mqttPassword={mqttPassword}
          setMqttPassword={setMqttPassword}
          mqttStatusMsg={mqttStatusMsg}
          isConnectingMqtt={isConnectingMqtt}
          onSaveMqtt={handleSaveMqtt}
        />

        {/* Card 2: FloodCast site escalation thresholds */}
        <VoltageFloodThresholdCard
          nodes={depthNodes}
          values={siteThresholds}
          allValue={allThreshold}
          onAllChange={setAllThreshold}
          onChange={(uid, value) => setSiteThresholds((prev) => ({ ...prev, [uid]: value }))}
          onApply={handleSaveThresholds}
          saving={isSavingThresholds}
        />

        {/* Card 5: Database Maintenance */}
        <DatabaseMaintenanceCard
          dbHost={dbHost}
          setDbHost={setDbHost}
          dbPort={dbPort}
          setDbPort={setDbPort}
          dbUser={dbUser}
          setDbUser={setDbUser}
          dbPassword={dbPassword}
          setDbPassword={setDbPassword}
          dbName={dbName}
          setDbName={setDbName}
          dbStatusMsg={dbStatusMsg}
          isUpdatingDb={isUpdatingDb}
          onSaveDb={handleSaveDbCredentials}
          onResetData={onResetData}
        />

        {/* Card 6: AI Assistant Provider */}
        <AiProviderCard />
      </div>
    </div>
  );
};
