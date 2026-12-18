export type SettingsSyncEvent =
  | { type: 'PORTS_CHANGED'; current_port?: string | null; baudrate?: number }
  | { type: 'MQTT_CHANGED'; host?: string; port?: number; topic?: string; enabled?: boolean; connected?: boolean }
  | { type: 'THRESHOLDS_CHANGED'; pole_thresholds_cm?: Record<string | number, number | null>; default_threshold_cm?: number | null }
  | {
      type: 'AI_SETTINGS_CHANGED';
      provider?: 'bedrock' | 'ollama';
      ollama_host?: string;
      ollama_model?: string;
      bedrock_model?: string;
      bedrock_configured?: boolean;
    }
  | { type: 'STREAM_CHANGED'; stream?: string };

type Listener = (event: SettingsSyncEvent) => void;

const listeners = new Set<Listener>();

export function emitSettingsSync(event: SettingsSyncEvent): void {
  listeners.forEach((listener) => listener(event));
}

export function subscribeSettingsSync(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
