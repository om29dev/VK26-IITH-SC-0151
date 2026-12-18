import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, Plus, Upload, Cpu, Layers } from 'lucide-react';
import type { PoleId, PortInfo, TelemetryPacket } from '../../types/telemetry';
import { changeLayout, getLayout, nodeTitle, roleLabel, useLayout } from '../../state/nodes';
import { MAX_RANGE_M, meshRoutes, useGeoNodes } from '../../constants/mapConfig';
import { apiFetch } from '../../api/client';
import { LeafletPoleMap, type PoleMapStatus } from '../map/LeafletPoleMap';
import { Card } from '../ui/primitives';
import { NodeForm } from '../setup/NodeForm';
import { NetworksCard } from '../setup/NetworksCard';

interface SiteSetupViewProps {
  latestByNode: Record<number, TelemetryPacket | null>;
  onBack: () => void;
  /** Warning that must stay visible while this screen covers the rest of the app */
  notice?: React.ReactNode;
}

export const SiteSetupView: React.FC<SiteSetupViewProps> = ({ latestByNode, onBack, notice }) => {
  const { nodes, networks } = useLayout();
  const placed = useGeoNodes();
  const [pickedId, setPickedId] = useState<PoleId | null>(null);
  const [count, setCount] = useState('1');
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [ports, setPorts] = useState<string[]>([]);
  const [bulkChoice, setBulkChoice] = useState<boolean | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/ports`);
        const json = await res.json();
        if (!cancelled && Array.isArray(json.ports)) setPorts(json.ports.map((p: PortInfo) => p.device));
      } catch {
        // backend offline: the port list stays empty
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const unplaced = nodes.filter((n) => !n.placed);
  const selected = nodes.find((n) => n.uid === pickedId) ?? unplaced[0] ?? nodes[0] ?? null;
  const detected = nodes.filter((n) => n.hardware_id && n.name.startsWith('Unplaced device'));

  // An empty site starts with the form open
  const bulkOpen = bulkChoice ?? nodes.length === 0;

  useEffect(() => {
    listRef.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [selected?.uid]);

  const statusByPole = useMemo(() => {
    const out: Record<number, PoleMapStatus> = {};
    for (const node of placed) out[node.id] = { online: true, neutral: true, hazard: null };
    return out;
  }, [placed]);

  const unreachable = useMemo(() => meshRoutes(placed).unreachable, [placed]);
  // '' is the first network there is; 'new' starts another
  const targetValue = target || String(networks[0]?.number ?? 'new');

  const addDevices = async (event: React.FormEvent) => {
    event.preventDefault();
    const known = new Set(getLayout().nodes.map((n) => n.uid));
    const failure = await changeLayout('/api/nodes/add', 'POST', { count: Number(count), network: targetValue === 'new' ? null : Number(targetValue) });
    setError(failure);
    if (failure) return;
    setPickedId(getLayout().nodes.find((n) => !known.has(n.uid))?.uid ?? null);
    setSearch('');
    setTarget('');
    setCount('1');
    setBulkChoice(false);
  };

  const addNode = async () => {
    const known = new Set(getLayout().nodes.map((n) => n.uid));
    const failure = await changeLayout('/api/nodes', 'POST', {});
    setError(failure);
    if (failure) return;
    const added = getLayout().nodes.find((n) => !known.has(n.uid));
    if (!added) return;
    setPickedId(added.uid);
    setSearch('');
    setBulkChoice(false);
  };

  const place = async (lat: number, lng: number) => {
    // Clicking only places a node that has no position yet; placed ones are dragged
    if (!selected || selected.placed) return;
    const failure = await changeLayout(`/api/nodes/${selected.uid}`, 'PATCH', { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    setError(failure);
    if (!failure) setPickedId(getLayout().nodes.find((n) => !n.placed)?.uid ?? selected.uid);
  };

  const move = async (uid: PoleId, lat: number, lng: number) => {
    setPickedId(uid);
    setError(await changeLayout(`/api/nodes/${uid}`, 'PATCH', { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }));
  };

  const exportLayout = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(getLayout(), null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'site-layout.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  const importLayout = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const document_ = JSON.parse(await file.text());
      setError(await changeLayout('/api/nodes/layout', 'PUT', { nodes: document_.nodes ?? [], networks: document_.networks ?? [] }));
    } catch {
      setError('That file is not a site layout.');
    }
  };

  const listed = nodes.filter((n) => `${nodeTitle(n)} ${roleLabel(n)}`.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <main className="nk-fullmap">
      <div className="nk-card nk-toolbar">
        <div className="nk-toolbar-group">
          <button type="button" className="nk-btn-secondary" onClick={onBack}>
            <ArrowLeft size={14} /> Back to Settings
          </button>
          <button type="button" className="nk-btn" style={{ height: '34px', padding: '0 16px', fontSize: '13px' }} onClick={addNode}>
            <Plus size={14} /> Add node
          </button>
          <button type="button" className="nk-btn-secondary" aria-expanded={bulkOpen} onClick={() => setBulkChoice(!bulkOpen)}>
            <Layers size={14} /> Add several
          </button>
        </div>
        <div className="nk-toolbar-group">
          <button type="button" className="nk-btn-secondary" onClick={exportLayout}>
            <Download size={14} /> Export layout
          </button>
          <button type="button" className="nk-btn-secondary" onClick={() => fileRef.current?.click()}>
            <Upload size={14} /> Import layout
          </button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={importLayout} aria-label="Layout file" />
        </div>
        {bulkOpen && (
          <form className="nk-toolbar-group nk-setup-bulk" onSubmit={addDevices} aria-label="Add devices">
            <label className="nk-field">
              Devices to add
              <input className="nk-input" style={{ width: '120px' }} type="number" min="1" max="500" required value={count} onChange={(e) => setCount(e.target.value)} />
            </label>
            <label className="nk-field">
              Into network
              <select className="nk-input" style={{ width: '180px' }} value={targetValue} onChange={(e) => setTarget(e.target.value)}>
                {networks.map((n) => (
                  <option key={n.number} value={n.number}>{n.name}</option>
                ))}
                <option value="new">New network</option>
              </select>
            </label>
            <button type="submit" className="nk-btn-secondary">Add devices</button>
          </form>
        )}
      </div>

      {notice}

      {error && <div className="nk-form-error" role="alert">{error}</div>}

      {unreachable.length > 0 && (
        <div className="nk-form-error" role="note">
          Out of reach: {unreachable.map((p) => `node ${p.number}`).join(', ')}. Each hop can be {MAX_RANGE_M} m at most, so move closer or add a node in between.
        </div>
      )}

      <div className="nk-fullmap__body nk-fullmap__body--setup">
        <section className="nk-card nk-setup-map" aria-label="Placement map">
          <div className="nk-setup-map__bar">
            <span role="status">
              {!selected
                ? 'Add nodes to begin.'
                : selected.placed
                  ? `Drag node ${selected.number} to move it.`
                  : `Click the map to place node ${selected.number}. ${unplaced.length} left to place.`}
            </span>
          </div>
          <div className="nk-setup-map__body">
            <LeafletPoleMap
              poles={placed}
              statusByPole={statusByPole}
              selectedPoleId={selected?.uid ?? 0}
              onSelectPole={setPickedId}
              showMeshLinks
              showCoverage
              showGrid={false}
              onPlace={place}
              onMove={move}
              autoFit={false}
            />
          </div>
        </section>

        <div className="nk-fullmap__side">
          {detected.length > 0 && selected && (
            <Card title="Detected devices">
              <p className="nk-muted" style={{ fontSize: '13px', margin: '0 0 10px' }}>
                These boards are sending data but are not linked to a marker. Pick a node in the list, then link the board to it.
              </p>
              {detected.map((board) => (
                <div key={board.uid} className="nk-detected">
                  <Cpu size={16} />
                  <span>
                    Hardware {board.hardware_id}, currently node {board.number}
                    {latestByNode[board.uid] ? ', reporting now' : ''}
                  </span>
                  <button
                    type="button"
                    className="nk-btn-secondary"
                    disabled={selected.uid === board.uid}
                    onClick={async () => setError(await changeLayout(`/api/nodes/${selected.uid}/assign-device`, 'POST', { detected_uid: board.uid }))}
                  >
                    Link to node {selected.number}
                  </button>
                </div>
              ))}
            </Card>
          )}

        <Card title={`Nodes (${nodes.length})`}>
          {nodes.length > 0 && (
            <input className="nk-input" aria-label="Search nodes" placeholder="Search by number, name or network" value={search} onChange={(e) => setSearch(e.target.value)} style={{ height: '30px', fontSize: '12px', marginBottom: '6px' }} />
          )}
          {nodes.length === 0 ? (
            <p className="nk-muted" style={{ fontSize: '13px' }}>No nodes yet. Add one, or several at once.</p>
          ) : (
            <ul ref={listRef} className="nk-node-list" style={{ maxHeight: '140px' }}>
              {listed.map((node) => (
                <li key={node.uid}>
                  <button
                    type="button"
                    aria-pressed={selected?.uid === node.uid}
                    onClick={() => setPickedId(node.uid)}
                    style={{ padding: '5px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
                  >
                    <b style={{ fontSize: '12px' }}>{nodeTitle(node)}</b>
                    <small style={{ fontSize: '11px' }}>
                      {roleLabel(node)}
                      {node.placed ? '' : ', not placed'}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {selected && (
            <NodeForm
              key={JSON.stringify(selected)}
              node={selected}
              networks={networks}
              showDetails={showDetails}
              onShowDetails={setShowDetails}
            />
          )}
        </Card>

          <NetworksCard networks={networks} nodes={nodes} ports={ports} />
        </div>
      </div>
    </main>
  );
};
