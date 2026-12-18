import React, { useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import { apiFetch, apiJson } from '../../api/client';
import { subscribeSettingsSync } from '../../state/settingsSync';
import { Button } from '../ui/primitives';

interface AiSettingsResponse {
  provider: 'bedrock' | 'ollama';
  ollama_host: string;
  ollama_model: string;
  bedrock_model: string;
  bedrock_configured: boolean;
  ollama_configured: boolean;
}

export const AiProviderCard: React.FC = () => {
  const [provider, setProvider] = useState<'bedrock' | 'ollama'>('bedrock');
  const [ollamaHost, setOllamaHost] = useState<string>('');
  const [ollamaModel, setOllamaModel] = useState<string>('');
  const [bedrockModel, setBedrockModel] = useState<string>('');
  const [bedrockConfigured, setBedrockConfigured] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => {
    apiFetch('/api/ai/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AiSettingsResponse | null) => {
        if (!data) return;
        setProvider(data.provider === 'ollama' ? 'ollama' : 'bedrock');
        setOllamaHost(data.ollama_host || '');
        setOllamaModel(data.ollama_model || '');
        setBedrockModel(data.bedrock_model || '');
        setBedrockConfigured(Boolean(data.bedrock_configured));
      })
      .catch(() => {});

    return subscribeSettingsSync((event) => {
      if (event.type !== 'AI_SETTINGS_CHANGED') return;
      if (event.provider === 'bedrock' || event.provider === 'ollama') setProvider(event.provider);
      if (typeof event.ollama_host === 'string') setOllamaHost(event.ollama_host);
      if (typeof event.ollama_model === 'string') setOllamaModel(event.ollama_model);
      if (typeof event.bedrock_model === 'string') setBedrockModel(event.bedrock_model);
      if (typeof event.bedrock_configured === 'boolean') setBedrockConfigured(event.bedrock_configured);
    });
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const updated = await apiJson<AiSettingsResponse>('/api/ai/settings', {
        method: 'POST',
        json: {
          provider,
          ollama_host: ollamaHost.trim(),
          ollama_model: ollamaModel.trim(),
        },
      });
      setProvider(updated.provider === 'ollama' ? 'ollama' : 'bedrock');
      setStatusMsg({
        text: `AI provider set to ${updated.provider === 'ollama' ? 'Ollama' : 'Amazon Bedrock'}.`,
        isError: false,
      });
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : 'Failed to update AI provider',
        isError: true,
      });
    } finally {
      setSaving(false);
      setTimeout(() => setStatusMsg(null), 4000);
    }
  };

  return (
    <section
      style={{
        backgroundColor: '#ffffff',
        border: '1px solid #e2e8f0',
        borderRadius: '8px',
        padding: '20px',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <Bot size={18} color="#2563eb" aria-hidden="true" />
        <div>
          <h3 style={{ fontSize: '15px', fontWeight: 700, margin: 0, color: '#0f172a' }}>
            AI Assistant Provider
          </h3>
          <span className="nk-muted" style={{ fontSize: '12px' }}>
            Amazon Bedrock is the default; switch to Ollama only when using a local or custom endpoint
          </span>
        </div>
      </div>

      <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            onClick={() => setProvider('bedrock')}
            style={{
              flex: 1,
              padding: '8px 12px',
              borderRadius: '6px',
              border: provider === 'bedrock' ? '1px solid #2563eb' : '1px solid #cbd5e1',
              backgroundColor: provider === 'bedrock' ? '#eff6ff' : '#f8fafc',
              color: provider === 'bedrock' ? '#1d4ed8' : '#334155',
              fontWeight: 600,
              fontSize: '13px',
              cursor: 'pointer',
            }}
          >
            Amazon Bedrock (Default)
          </button>
          <button
            type="button"
            onClick={() => setProvider('ollama')}
            style={{
              flex: 1,
              padding: '8px 12px',
              borderRadius: '6px',
              border: provider === 'ollama' ? '1px solid #2563eb' : '1px solid #cbd5e1',
              backgroundColor: provider === 'ollama' ? '#eff6ff' : '#f8fafc',
              color: provider === 'ollama' ? '#1d4ed8' : '#334155',
              fontWeight: 600,
              fontSize: '13px',
              cursor: 'pointer',
            }}
          >
            Ollama (Optional)
          </button>
        </div>

        {provider === 'bedrock' ? (
          <div style={{ fontSize: '12px', color: '#475569', backgroundColor: '#f8fafc', padding: '10px 12px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
            <div>
              <strong>Status:</strong> {bedrockConfigured ? 'Configured' : 'Not configured (falls back to rule engine)'}
            </div>
            {bedrockModel && (
              <div style={{ marginTop: '4px' }}>
                <strong>Model:</strong> {bedrockModel}
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', fontWeight: 600, color: '#334155' }}>
              Ollama Host URL
              <input
                type="text"
                value={ollamaHost}
                onChange={(e) => setOllamaHost(e.target.value)}
                placeholder="http://localhost:11434"
                style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', fontWeight: 600, color: '#334155' }}>
              Ollama Model
              <input
                type="text"
                value={ollamaModel}
                onChange={(e) => setOllamaModel(e.target.value)}
                placeholder="qwen2.5:7b"
                style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px' }}
              />
            </label>
          </div>
        )}

        {statusMsg && (
          <div
            style={{
              fontSize: '12px',
              color: statusMsg.isError ? '#b91c1c' : '#15803d',
              fontWeight: 500,
            }}
          >
            {statusMsg.text}
          </div>
        )}

        <div>
          <Button type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save AI provider'}
          </Button>
        </div>
      </form>
    </section>
  );
};
