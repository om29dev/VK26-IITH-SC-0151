import React, { useState } from 'react';
import { MapPinOff, Save, Trash2 } from 'lucide-react';
import { SENSOR_LABELS, changeLayout, type NetworkInfo, type NodeInfo, type SensorKind } from '../../state/nodes';
import { MAX_RANGE_M } from '../../constants/mapConfig';

interface NodeFormProps {
  node: NodeInfo;
  networks: NetworkInfo[];
  /** Held by the page so the section stays open while moving between nodes */
  showDetails: boolean;
  onShowDetails: (open: boolean) => void;
}

const SENSOR_KINDS = Object.keys(SENSOR_LABELS) as SensorKind[];

const toDraft = (node: NodeInfo) => ({
  number: String(node.number),
  name: node.name,
  network: String(node.network),
  role: node.role,
  radius: String(node.radius),
  hardware_id: node.hardware_id ?? '',
  lat: node.lat === null ? '' : String(node.lat),
  lng: node.lng === null ? '' : String(node.lng),
  sensors: node.sensors
});

/** Edits one node. Mount it with a key that changes when the saved node changes. */
export const NodeForm: React.FC<NodeFormProps> = ({ node, networks, showDetails, onShowDetails }) => {
  const [draft, setDraft] = useState(() => toDraft(node));
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const set = (patch: Partial<typeof draft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const nextNetwork = Math.max(0, ...networks.map((n) => n.number)) + 1;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const hasPosition = draft.lat.trim() !== '' || draft.lng.trim() !== '';
    setError(
      await changeLayout(`/api/nodes/${node.uid}`, 'PATCH', {
        number: Number(draft.number),
        name: draft.name.trim() || `Node ${draft.number}`,
        network: Number(draft.network),
        role: draft.role,
        radius: Number(draft.radius),
        sensors: draft.sensors,
        hardware_id: draft.hardware_id.trim() || null,
        lat: hasPosition ? Number(draft.lat) : null,
        lng: hasPosition ? Number(draft.lng) : null
      })
    );
  };

  const toggle = (kind: SensorKind) =>
    set({ sensors: draft.sensors.includes(kind) ? draft.sensors.filter((s) => s !== kind) : [...draft.sensors, kind] });

  return (
    <form className="nk-node-form" onSubmit={save} aria-label={`Edit node ${node.number}`}>
      <div className="nk-form-grid">
        <label className="nk-field">
          Node number
          <input className="nk-input" type="number" min="1" required value={draft.number} onChange={(e) => set({ number: e.target.value })} />
        </label>
        <label className="nk-field">
          Name
          <input className="nk-input" maxLength={80} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="nk-field">
          Network
          <select className="nk-input" value={draft.network} onChange={(e) => set({ network: e.target.value })}>
            {networks.map((n) => (
              <option key={n.number} value={n.number}>{n.name}</option>
            ))}
            <option value={nextNetwork}>New network {nextNetwork}</option>
          </select>
        </label>
        <label className="nk-field">
          Role
          <select className="nk-input" value={draft.role} onChange={(e) => set({ role: e.target.value as NodeInfo['role'] })}>
            <option value="gateway">Gateway</option>
            <option value="relay">Relay</option>
          </select>
        </label>
      </div>

      <fieldset className="nk-sensor-list" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 10px', padding: '8px 10px' }}>
        <legend>Sensors fitted</legend>
        {SENSOR_KINDS.map((kind) => (
          <label key={kind} style={{ fontSize: '12px', margin: 0 }}>
            <input type="checkbox" checked={draft.sensors.includes(kind)} onChange={() => toggle(kind)} />
            {SENSOR_LABELS[kind]}
          </label>
        ))}
      </fieldset>

      <details className="nk-node-details" open={showDetails} onToggle={(e) => onShowDetails(e.currentTarget.open)}>
        <summary>Position, coverage and board</summary>
        <div className="nk-form-grid">
          <label className="nk-field">
            Latitude
            <input className="nk-input" type="number" step="any" min="-90" max="90" value={draft.lat} onChange={(e) => set({ lat: e.target.value })} />
          </label>
          <label className="nk-field">
            Longitude
            <input className="nk-input" type="number" step="any" min="-180" max="180" value={draft.lng} onChange={(e) => set({ lng: e.target.value })} />
          </label>
          <label className="nk-field">
            Coverage radius (m)
            <input className="nk-input" type="number" step="any" min="1" max={MAX_RANGE_M} required value={draft.radius} onChange={(e) => set({ radius: e.target.value })} />
          </label>
          <label className="nk-field">
            Hardware ID
            <input className="nk-input" maxLength={40} placeholder="Set when detected" value={draft.hardware_id} onChange={(e) => set({ hardware_id: e.target.value })} />
          </label>
        </div>
      </details>

      {error && <div className="nk-form-error" role="alert">{error}</div>}

      <div className="nk-form-actions" style={{ display: 'flex', gap: '6px', flexWrap: 'nowrap', alignItems: 'center' }}>
        <button type="submit" className="nk-btn" style={{ height: '30px', padding: '0 10px', fontSize: '12px', whiteSpace: 'nowrap' }}>
          <Save size={13} /> Save node
        </button>
        {node.placed && (
          <button
            type="button"
            className="nk-btn-secondary"
            style={{ height: '30px', padding: '0 10px', fontSize: '12px', whiteSpace: 'nowrap' }}
            onClick={async () => setError(await changeLayout(`/api/nodes/${node.uid}`, 'PATCH', { lat: null, lng: null }))}
          >
            <MapPinOff size={13} /> Take off map
          </button>
        )}
        {confirmingDelete ? (
          <>
            <button
              type="button"
              className="nk-btn-secondary nk-btn-danger"
              style={{ height: '30px', padding: '0 10px', fontSize: '12px', whiteSpace: 'nowrap' }}
              onClick={async () => setError(await changeLayout(`/api/nodes/${node.uid}`, 'DELETE'))}
            >
              Yes, delete node {node.number}
            </button>
            <button
              type="button"
              className="nk-btn-secondary"
              style={{ height: '30px', padding: '0 10px', fontSize: '12px', whiteSpace: 'nowrap' }}
              onClick={() => setConfirmingDelete(false)}
            >
              Keep it
            </button>
          </>
        ) : (
          <button
            type="button"
            className="nk-btn-secondary nk-btn-danger"
            style={{ height: '30px', padding: '0 10px', fontSize: '12px', whiteSpace: 'nowrap' }}
            onClick={() => setConfirmingDelete(true)}
          >
            <Trash2 size={13} /> Delete
          </button>
        )}
      </div>
    </form>
  );
};
