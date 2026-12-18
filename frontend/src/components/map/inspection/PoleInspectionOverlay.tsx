import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Box, Package, PackageOpen, Tag, RotateCcw, Wifi, WifiOff, MapPin, Zap, Droplet, Activity, Gauge, Network, Clock, Plug, Radio } from 'lucide-react';
import type { PoleId, PoleState, TelemetryPacket } from '../../../types/telemetry';
import { distanceMetres, meshRoutes, networkColour, type PoleGeoConfig } from '../../../constants/mapConfig';
import type { PoleMapStatus } from '../LeafletPoleMap';
import { PoleScene, type PoleSceneState, type SceneNeighbour } from './PoleScene';
import { getNode } from '../../../state/nodes';
import { hardwareFor, moduleReading, moduleState, reading, MODULE_STATE_LABEL, type ModuleState } from './poleHardware';
import './poleInspection.css';

export interface PoleInspectionOverlayProps {
  poleId: PoleId;
  /** Screen point (relative to the overlay) the reveal grows from: the clicked marker */
  origin: { x: number; y: number } | null;
  poles: PoleGeoConfig[];
  packets: Record<number, TelemetryPacket | null>;
  poleStateMap: Record<number, PoleState>;
  statusByPole: Record<number, PoleMapStatus>;
  onSwitchPole: (id: PoleId) => void;
  onClose: () => void;
}

const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

const bearing = (a: PoleGeoConfig, b: PoleGeoConfig) => {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
};

const coords = (p: PoleGeoConfig) =>
  `${Math.abs(p.lat).toFixed(4)}° ${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lng).toFixed(4)}° ${p.lng >= 0 ? 'E' : 'W'}`;

const formatDistance = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

const formatStamp = (ts: number) =>
  new Date(ts * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });

const STATE_TONE: Record<ModuleState, string> = {
  live: 'live',
  stale: 'stale',
  not_connected: 'muted',
  not_reported: 'muted',
  no_data: 'muted'
};

const PoleInspectionOverlay: React.FC<PoleInspectionOverlayProps> = ({
  poleId,
  origin,
  poles,
  packets,
  poleStateMap,
  statusByPole,
  onSwitchPole,
  onClose
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PoleScene | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const lastPacketKey = useRef<Record<number, string>>({});
  const [webglError, setWebglError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [showLabels, setShowLabels] = useState(true);
  const [wholeNetwork, setWholeNetwork] = useState(true);
  const [boxOpen, setBoxOpen] = useState(false);
  const [reducedMotion] = useState(prefersReducedMotion);

  const pole = poles.find((p) => p.id === poleId) ?? poles[0];
  const isRoot = pole.isGateway;
  // Only this node's own network
  const peers = useMemo(() => poles.filter((p) => p.network === pole.network), [poles, pole.network]);
  const gateway = peers.find((p) => p.isGateway);
  const packet = packets[pole.id] ?? null;
  const poleState = poleStateMap[pole.id];
  const online = Boolean(statusByPole[pole.id]?.online);
  const hazard = statusByPole[pole.id]?.hazard ?? null;

  const modules = useMemo(
    () => hardwareFor(getNode(pole.id)).map((spec) => ({ spec, state: moduleState(spec, packet, online), reading: moduleReading(spec, packet) })),
    [pole.id, packet, online]
  );

  const neighbours: (SceneNeighbour & { pole: PoleGeoConfig })[] = useMemo(() => {
    // Only the nodes this one is in radio reach of on its route
    const others = meshRoutes(peers).links.flatMap((l) => (l.from.id === pole.id ? [l.to] : l.to.id === pole.id ? [l.from] : []));
    return others.map((p) => ({
      id: p.id,
      pole: p,
      label: String(p.number),
      isRoot: p.isGateway,
      online: Boolean(statusByPole[p.id]?.online),
      distanceM: distanceMetres(pole, p),
      bearingDeg: bearing(pole, p)
    }));
  }, [peers, statusByPole, pole]);

  // Every placed node of every network, positioned relative to the inspected one
  const sceneNodes = useMemo(
    () =>
      poles
        .filter((p) => p.id !== pole.id)
        .map((p) => ({
          id: p.id,
          label: String(p.number),
          isRoot: p.isGateway,
          online: Boolean(statusByPole[p.id]?.online),
          hazard: statusByPole[p.id]?.hazard ?? null,
          distanceM: distanceMetres(pole, p),
          bearingDeg: bearing(pole, p)
        })),
    [poles, statusByPole, pole]
  );
  const sceneLinks = useMemo(
    () => meshRoutes(poles).links.map((l) => ({ from: l.from.id, to: l.to.id, metres: l.metres, colour: networkColour(l.from.network) })),
    [poles]
  );

  const close = useCallback(() => {
    if (reducedMotion) onClose();
    else setClosing(true);
  }, [onClose, reducedMotion]);

  // animationend is skipped in background tabs and can lag on software-rendered WebGL; never trap the operator
  useEffect(() => {
    if (!closing) return;
    const id = window.setTimeout(onClose, 650);
    return () => window.clearTimeout(id);
  }, [closing, onClose]);

  // Scene lifecycle: one WebGL context for the life of the overlay
  useEffect(() => {
    const host = stageRef.current;
    if (!host) return;
    let scene: PoleScene | null = null;
    try {
      scene = new PoleScene(host, {
        reducedMotion,
        onBoxChange: (open) => {
          setBoxOpen(open);
          if (open) setWholeNetwork(false);
        }
      });
      sceneRef.current = scene;
    } catch (err) {
      // oxlint-disable-next-line react/set-state-in-effect -- the failure is only known after the canvas exists
      setWebglError(err instanceof Error ? err.message : 'WebGL is not available in this browser.');
    }
    return () => {
      scene?.dispose();
      sceneRef.current = null;
    };
  }, [reducedMotion]);

  useEffect(() => {
    const depth = reading(packet, 'water_depth');
    const state: PoleSceneState = {
      poleId: pole.id,
      isRoot,
      online,
      modules,
      nodes: sceneNodes,
      links: sceneLinks,
      pitchDeg: null,
      rollDeg: null,
      tiltedBySwitch: packet?.is_upright === false,
      waterDepthCm: depth,
      showLabels
    };
    sceneRef.current?.setState(state);
  }, [pole.id, isRoot, online, modules, sceneNodes, sceneLinks, packet, showLabels]);

  // Fire animations only when a genuinely new packet lands
  const packetKeys = poles.map((p) => {
    const pk = packets[p.id];
    return pk ? `${p.id}:${pk.seq}:${pk.timestamp}` : `${p.id}:none`;
  });
  const packetSignature = packetKeys.join('|');
  useEffect(() => {
    for (const key of packetSignature.split('|')) {
      const [idText] = key.split(':');
      const id = Number(idText);
      const prev = lastPacketKey.current[id];
      lastPacketKey.current[id] = key;
      if (prev !== undefined && prev !== key && !key.endsWith(':none')) sceneRef.current?.emitPacket(id);
    }
  }, [packetSignature]);

  useEffect(() => {
    backRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape shuts an open sensor box first, then leaves the 3D view
      if (sceneRef.current?.isBoxOpen) sceneRef.current.setBoxOpen(false);
      else close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const voltage = reading(packet, 'voltage');
  const depth = reading(packet, 'water_depth');
  const batteryPct = reading(packet, 'battery_pct');
  const batteryV = reading(packet, 'battery_v');
  const upright = packet?.is_upright;
  const secondsSince = poleState?.secondsSince ?? null;

  const tiltSwitch =
    upright === null || upright === undefined
      ? null
      : upright ? 'Upright' : 'Tilted';

  const relays = peers.filter((p) => !p.isGateway);
  const relayCount = relays.length;
  const relaysOnline = relays.filter((p) => statusByPole[p.id]?.online).length;
  const mesh = isRoot
    ? packet || relaysOnline > 0
      ? { text: `Gateway, forwarding ${relaysOnline} of ${relayCount} relays`, ok: relaysOnline > 0 || online }
      : { text: 'No traffic received', ok: null }
    : !packet
      ? { text: 'Never seen on the mesh', ok: null }
      : online
        ? { text: `Reaching gateway node ${gateway?.number ?? ''}`, ok: true }
        : { text: `Lost, last packet ${secondsSince ?? '?'} s ago`, ok: false };

  const powerStatus = !packet
    ? { text: 'Unknown, no packets', ok: null }
    : online
      ? { text: 'Powered and transmitting', ok: true }
      : { text: `Unknown, silent for ${secondsSince ?? '?'} s`, ok: false };

  const value = (v: number | null, unit: string, digits = 1) => (v === null ? null : `${v.toFixed(digits)} ${unit}`);

  const rows: { icon: React.ReactNode; label: string; text: string | null; ok?: boolean | null }[] = [
    { icon: <Zap size={15} />, label: 'AC Voltage', text: value(voltage ?? 0, 'V', 2) },
    { icon: <Droplet size={15} />, label: 'Water depth', text: value(depth ?? 0, 'cm') },
    { icon: <Activity size={15} />, label: 'Battery', text: `${Math.round(batteryPct ?? 0)}% (${(batteryV ?? 0).toFixed(2)} V)` },
    { icon: <Gauge size={15} />, label: 'Pole structure', text: tiltSwitch ?? '0', ok: upright === undefined || upright === null ? null : upright },
    { icon: <Network size={15} />, label: 'Mesh connectivity', text: mesh.text, ok: mesh.ok },
    { icon: <Plug size={15} />, label: 'Power status', text: powerStatus.text, ok: powerStatus.ok }
  ];

  const style = {
    '--ox': origin ? `${origin.x}px` : '50%',
    '--oy': origin ? `${origin.y}px` : '50%'
  } as React.CSSProperties;

  return (
    <div
      className={`nk-pole3d${closing ? ' nk-pole3d--closing' : ''}${reducedMotion ? ' nk-pole3d--still' : ''}`}
      style={style}
      role="dialog"
      aria-modal="false"
      aria-label={`3D inspection of ${pole.name}`}
      onAnimationEnd={(e) => {
        if (closing && e.target === e.currentTarget) onClose();
      }}
    >
      <div className="nk-pole3d__stage">
        <div ref={stageRef} className="nk-pole3d__canvas" />

        {webglError && (
          <div className="nk-pole3d__fallback">
            <Box size={28} />
            <strong>3D view unavailable</strong>
            <span>WebGL could not start in this browser ({webglError}). Live node data is still shown on the right.</span>
          </div>
        )}

        <div className="nk-pole3d__toolbar">
          <button ref={backRef} type="button" className="nk-pole3d__back" onClick={close}>
            <ArrowLeft size={17} /> Back to map
          </button>
          <div className="nk-pole3d__tabs" role="tablist" aria-label="Inspect node">
            {peers.map((p) => {
              const st = statusByPole[p.id];
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={p.id === pole.id}
                  onClick={() => onSwitchPole(p.id as PoleId)}
                  title={`${p.name}: ${st?.online ? 'online' : 'offline'}`}
                >
                  <i className={st?.online ? (p.isGateway ? 'is-root' : 'is-relay') : 'is-offline'} />Node {p.number}
                </button>
              );
            })}
          </div>
          <div className="nk-pole3d__tools">
            <button
              type="button"
              aria-pressed={wholeNetwork}
              onClick={() => {
                sceneRef.current?.setView(wholeNetwork ? 'node' : 'network');
                setWholeNetwork(!wholeNetwork);
              }}
              title="Show every node, or zoom in on this one"
            >
              <Network size={15} /> All nodes
            </button>
            <button
              type="button"
              aria-pressed={boxOpen}
              onClick={() => sceneRef.current?.setBoxOpen(!boxOpen)}
              title="Open the sensor box to see the boards inside (or click the box)"
            >
              {boxOpen ? <PackageOpen size={15} /> : <Package size={15} />} {boxOpen ? 'Close box' : 'Open box'}
            </button>
            <button type="button" aria-pressed={showLabels} onClick={() => setShowLabels((v) => !v)} title="Component labels">
              <Tag size={15} /> Labels
            </button>
            <button type="button" onClick={() => sceneRef.current?.resetView()} title="Replay camera approach">
              <RotateCcw size={15} /> Reset view
            </button>
          </div>
        </div>

        <div className="nk-pole3d__caption">
          <span className="nk-pole3d__dot nk-pole3d__dot--pulse" /> Pulse = a packet that arrived, routes estimated from node positions
          <span className="nk-pole3d__dot nk-pole3d__dot--ping" /> Ultrasonic ping on each water-depth reading
          <span className="nk-pole3d__hint">Drag to orbit, scroll to zoom</span>
        </div>
      </div>

      <aside className="nk-pole3d__info" aria-label={`${pole.name} details`}>
        <header className="nk-pole3d__head">
          <span className={`nk-pole3d__badge-icon${online ? ' is-online' : ''}`}>{online ? <Wifi size={24} /> : <WifiOff size={22} />}</span>
          <div>
            <div className="nk-pole3d__title">
              <h3>Node {pole.number}</h3>
              <span className={`nk-pole3d__status ${online ? 'is-online' : 'is-offline'}`}>{online ? 'ONLINE' : 'OFFLINE'}</span>
            </div>
            <p>{pole.role}</p>
          </div>
        </header>
        {hazard && <div className="nk-pole3d__hazard">{hazard}</div>}

        <dl className="nk-pole3d__list">
          <div>
            <dt><MapPin size={15} /> GPS coordinates</dt>
            <dd title="Configured installation coordinates (telemetry carries no GPS fix)">{coords(pole)}<small>configured site position</small></dd>
          </div>
          {rows.map((r) => (
            <div key={r.label}>
              <dt>{r.icon} {r.label}</dt>
              <dd className={r.text === null ? 'is-muted' : r.ok === true ? 'is-ok' : r.ok === false ? 'is-bad' : undefined}>{r.text ?? '0'}</dd>
            </div>
          ))}
          <div>
            <dt><Clock size={15} /> Last telemetry</dt>
            <dd className={packet ? undefined : 'is-muted'}>
              {packet ? formatStamp(packet.timestamp) : 'No packets received'}
              {packet && secondsSince !== null && <small>{secondsSince} s ago{packet.mesh_node_id ? `, hardware ${packet.mesh_node_id}` : ''}</small>}
            </dd>
          </div>
        </dl>

        <section className="nk-pole3d__section">
          <h4><Radio size={15} /> Connected nodes</h4>
          {neighbours.map((n) => (
            <button key={n.id} type="button" className="nk-pole3d__node" onClick={() => onSwitchPole(n.id as PoleId)}>
              <i className={n.online ? (n.isRoot ? 'is-root' : 'is-relay') : 'is-offline'} />
              <span>Node {n.label} {n.isRoot ? '(gateway)' : '(relay)'}</span>
              <em>{formatDistance(n.distanceM)}, {n.online ? 'Online' : 'Offline'}</em>
            </button>
          ))}
        </section>

        <section className="nk-pole3d__section">
          <h4><Box size={15} /> Hardware on this node</h4>
          <ul className="nk-pole3d__hw">
            {modules.map((m) => (
              <li key={m.spec.id}>
                <span>
                  <b>{m.spec.part}</b>
                  <small>{m.spec.purpose}</small>
                </span>
                <em className={`tone-${STATE_TONE[m.state]}`}>{MODULE_STATE_LABEL[m.state]}</em>
              </li>
            ))}
          </ul>
        </section>
      </aside>
    </div>
  );
};

export default PoleInspectionOverlay;
