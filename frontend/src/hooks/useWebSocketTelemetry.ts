import { useState, useEffect, useRef, useCallback } from 'react';
import type { TelemetryPacket, PortInfo, PoleId, WebSocketFloodForecast } from '../types/telemetry';
import { trimPerPole } from '../utils/telemetrySeries';
import { fromWire, fromWireList, isTelemetry } from '../utils/wire';
import { fetchLayout, setLayout } from '../state/nodes';
import { emitSettingsSync } from '../state/settingsSync';
import { apiFetch, WS_URL } from '../api/client';
import { subscribeSimAlerts, subscribeSimTelemetry } from '../simulation/simEngine';
import type { LatestByNode } from './useHazardDetection';
import type { AlertSocketEvent } from './useAlerts';

const HISTORY_PER_POLE = 90;
/** The gateway firmware's serial speed. */
export const DEFAULT_BAUD = 115200;

export function useWebSocketTelemetry(onWsMessage?: (data: AlertSocketEvent) => void) {
  const [telemetryHistory, setTelemetryHistory] = useState<TelemetryPacket[]>([]);
  const [latestByNode, setLatestByNode] = useState<LatestByNode>({});
  const [latestAny, setLatestAny] = useState<TelemetryPacket | null>(null);
  const [latestForecastByPole, setLatestForecastByPole] = useState<Partial<Record<PoleId, WebSocketFloodForecast>>>({});

  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [selectedPort, setSelectedPort] = useState<string>('');
  const [serialConnected, setSerialConnected] = useState<boolean>(false);
  const [mqttConnected, setMqttConnected] = useState<boolean>(false);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [packetRate, setPacketRate] = useState<number>(0);
  const [streamSource, setStreamSource] = useState<string | null>(null);
  const streamRef = useRef<string | null>(null);

  const packetCountRef = useRef<number>(0);
  const historyRef = useRef<TelemetryPacket[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const onWsMessageRef = useRef(onWsMessage);
  useEffect(() => {
    onWsMessageRef.current = onWsMessage;
  });

  const scanPorts = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/ports`);
      const json = await res.json();
      setPorts(json.ports || []);
      setSerialConnected(Boolean(json.is_connected));
      if (json.current_port) {
        setSelectedPort(json.current_port);
      } else if (json.ports?.length > 0 && !selectedPort) {
        setSelectedPort(json.ports[0].device);
      }

      const mqttRes = await apiFetch(`/api/mqtt`);
      const mqttJson = await mqttRes.json();
      setMqttConnected(Boolean(mqttJson.connected));
    } catch (err) {
      console.warn('Backend unreachable during status poll', err);
    }
  }, [selectedPort]);

  const hydrateRecent = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/telemetry/recent?limit=300`);
      const json = await res.json();
      const rows = fromWireList(json.data);
      if (rows.length > 0) {
        historyRef.current = trimPerPole(rows, HISTORY_PER_POLE);
        setTelemetryHistory(historyRef.current);

        const now = Date.now() / 1000;
        const recent = rows.filter((pkt) => now - (pkt.timestamp || 0) < 30);
        if (recent.length > 0) {
          setLatestByNode((prev) => ({ ...prev, ...Object.fromEntries(recent.map((p) => [p.pole_id, p])) }));
          setLatestAny(recent[recent.length - 1]);
        }
      }
    } catch (err) {
      console.warn('Could not fetch recent telemetry', err);
    }
  }, []);

  const clearLiveState = useCallback(() => {
    historyRef.current = [];
    setTelemetryHistory([]);
    setLatestByNode({});
    setLatestAny(null);
    setLatestForecastByPole({});
  }, []);

  /** Switching streams discards everything on screen; none of it came from the new one. */
  const applyStream = useCallback((stream: string) => {
    const previous = streamRef.current;
    streamRef.current = stream;
    setStreamSource(stream);
    if (previous !== null && previous !== stream) {
      clearLiveState();
      hydrateRecent();
    }
  }, [clearLiveState, hydrateRecent]);

  const handleConfigUpdate = useCallback(async (portName: string, baudRate = DEFAULT_BAUD) => {
    try {
      await apiFetch('/api/ports/config', {
        method: 'POST',
        json: { port: portName, baudrate: baudRate }
      });
      setSelectedPort(portName);
      scanPorts();
    } catch (err) {
      console.error('Port configuration failed', err);
    }
  }, [scanPorts]);

  const handleResetData = useCallback(async () => {
    try {
      await apiFetch(`/api/telemetry/reset`, { method: 'POST' });
      clearLiveState();
    } catch (err) {
      console.error('Telemetry reset failed', err);
    }
  }, [clearLiveState]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- state is set when the request returns
    scanPorts();
    fetchLayout();
    hydrateRecent();

    const rateInterval = setInterval(() => {
      setPacketRate(packetCountRef.current);
      packetCountRef.current = 0;
    }, 1000);

    let reconnectTimer: ReturnType<typeof setTimeout>;

    const connectWebSocket = () => {
      if (import.meta.env.VITE_SIMULATION_MODE === 'true') {
        setWsConnected(true);
        setSerialConnected(true);
        fetchLayout();
        const unsubTelemetry = subscribeSimTelemetry((batch) => {
          for (const reading of batch) {
            packetCountRef.current += 1;
            setLatestAny(reading);
            setLatestByNode((prev) => ({ ...prev, [reading.pole_id]: reading }));
            if (reading.flood_forecast) {
              const forecast = reading.flood_forecast;
              setLatestForecastByPole((prev) => ({ ...prev, [reading.pole_id]: forecast }));
            }
            historyRef.current = trimPerPole([...historyRef.current, reading], HISTORY_PER_POLE);
          }
          window.requestAnimationFrame(() => {
            setTelemetryHistory(historyRef.current);
          });
        });
        const unsubAlerts = subscribeSimAlerts((event) => {
          if (onWsMessageRef.current) onWsMessageRef.current(event as AlertSocketEvent);
        });
        wsRef.current = {
          close: () => {
            unsubTelemetry();
            unsubAlerts();
          }
        } as unknown as WebSocket;
        return;
      }
      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        fetchLayout();
      };

      ws.onmessage = (event) => {
        try {
          const packet = JSON.parse(event.data);
          if (onWsMessageRef.current) onWsMessageRef.current(packet);

          if (packet.type === 'CONNECTION_ESTABLISHED') {
            setSerialConnected(Boolean(packet.serial_connected));
            setMqttConnected(Boolean(packet.mqtt_connected));
            if (packet.stream) applyStream(packet.stream);
            return;
          }

          if (packet.type === 'STREAM_CHANGED') {
            applyStream(packet.stream);
            emitSettingsSync(packet);
            return;
          }

          if (packet.type === 'PORTS_CHANGED') {
            if (typeof packet.current_port === 'string') setSelectedPort(packet.current_port);
            emitSettingsSync(packet);
            return;
          }

          if (packet.type === 'MQTT_CHANGED') {
            if (typeof packet.connected === 'boolean') setMqttConnected(packet.connected);
            emitSettingsSync(packet);
            return;
          }

          if (packet.type === 'THRESHOLDS_CHANGED' || packet.type === 'AI_SETTINGS_CHANGED') {
            emitSettingsSync(packet);
            return;
          }

          if (packet.type === 'TELEMETRY_RESET') {
            clearLiveState();
            return;
          }

          if (packet.type === 'NODES_CHANGED') {
            setLayout(packet);
            return;
          }

          if (isTelemetry(packet)) {
            const reading = fromWire(packet);
            packetCountRef.current += 1;
            setLatestAny(reading);
            setLatestByNode((prev) => ({ ...prev, [reading.pole_id]: reading }));
            if (reading.flood_forecast) {
              const forecast = reading.flood_forecast;
              setLatestForecastByPole((prev) => ({ ...prev, [reading.pole_id]: forecast }));
            }

            historyRef.current = trimPerPole([...historyRef.current, reading], HISTORY_PER_POLE);
            window.requestAnimationFrame(() => {
              setTelemetryHistory(historyRef.current);
            });
          }
        } catch {
          // Ignore control frames
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        reconnectTimer = setTimeout(connectWebSocket, 2000);
      };

      ws.onerror = () => ws.close();
    };

    connectWebSocket();

    return () => {
      clearInterval(rateInterval);
      clearTimeout(reconnectTimer);
      if (wsRef.current) wsRef.current.close();
    };
  }, [scanPorts, hydrateRecent, applyStream, clearLiveState]);

  return {
    telemetryHistory,
    latestByNode,
    latestAny,
    latestForecastByPole,
    ports,
    selectedPort,
    serialConnected,
    mqttConnected,
    wsConnected,
    packetRate,
    streamSource,
    scanPorts,
    handleConfigUpdate,
    handleResetData
  };
}
