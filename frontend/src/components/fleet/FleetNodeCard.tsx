import React, { useEffect, useId, useRef, useState } from 'react';
import {
  MoreVertical,
  Clock,
  Network,
  Activity,
  Zap,
  Waves,
  Ruler,
  TrendingUp,
  Signal,
  ShieldCheck,
  Filter,
  BatteryCharging,
  Battery,
  BarChart3,
  ArrowRight,
  RefreshCw,
  ExternalLink,
  Maximize,
  Router
} from 'lucide-react';
import type { PoleId, TelemetryPacket, PoleState } from '../../types/telemetry';
import type { NodeInfo, SensorKind } from '../../state/nodes';
import {
  batteryPctSeverity,
  batteryVoltSeverity,
  echoConfidenceSeverity,
  formatUptime,
  numOrZero,
  riseRateSeverity,
  structureSeverity,
  voltageSeverity,
  waterDepthSeverity,
  type MetricSeverity
} from '../../utils/severity';
import { FleetMapThumb } from './FleetMapThumb';
import { useConnectionCheck } from './useConnectionCheck';

interface FleetNodeCardProps {
  node: NodeInfo;
  name: string;
  type: string;
  packet: TelemetryPacket | null;
  state?: PoleState;
  isRoot: boolean;
  relaySummary?: { onlineRelays: number; totalRelays: number };
  site: { lat: number; lng: number } | null;
  onSelectPole: (id: PoleId) => void;
  onExpandMap: (id: PoleId) => void;
}

const relativeAge = (seconds: number) => {
  if (seconds < 10) return 'Just now';
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
};

/** Re-renders on an interval so relative times stay honest without new packets. */
const useNow = (intervalMs: number) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
};

interface MetricRow {
  key: string;
  label: string;
  icon: React.ReactNode;
  text: string;
  severity: MetricSeverity;
}

export const FleetNodeCard: React.FC<FleetNodeCardProps> = ({
  node,
  name,
  type,
  packet,
  state,
  isRoot,
  relaySummary,
  site,
  onSelectPole,
  onExpandMap
}) => {
  const id = node.uid;
  const now = useNow(5000);
  const online = state?.isOffline === false;
  const hasSensors = node.sensors.length > 0;
  const isDown = hasSensors && Boolean(state?.isDown);
  const ageSeconds = packet ? Math.max(0, Math.round(now / 1000 - packet.timestamp)) : state?.secondsSince ?? null;
  const { checking, report, run } = useConnectionCheck(id, state?.secondsSince ?? ageSeconds, Boolean(packet) || online);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const depth = numOrZero(packet, 'water_depth');
  const dist = numOrZero(packet, 'distance');
  const riseRate = numOrZero(packet, 'rise_rate');
  const usQual = numOrZero(packet, 'us_quality');
  const volt = numOrZero(packet, 'voltage');
  const spikes = numOrZero(packet, 'spikes_rejected');
  const battPct = numOrZero(packet, 'battery_pct');
  const battV = numOrZero(packet, 'battery_v');
  const upright = packet?.is_upright;

  const fitted = (...kinds: SensorKind[]) => kinds.some((k) => node.sensors.includes(k));
  const sev = (s: MetricSeverity): MetricSeverity => (!online ? 'offline' : s);

  const sensorRows: MetricRow[] = hasSensors
    ? [
        ...(fitted('water_depth')
          ? [
              { key: 'water_depth', label: 'Water depth', icon: <Waves size={17} color="#2563eb" />, text: `${depth.toFixed(1)} cm`, severity: sev(waterDepthSeverity(depth)) },
              { key: 'distance', label: 'Distance', icon: <Ruler size={17} color="#0284c7" />, text: `${dist.toFixed(1)} cm`, severity: sev('normal') },
              { key: 'rise_rate', label: 'Rise rate', icon: <TrendingUp size={17} color="#2563eb" />, text: `${riseRate.toFixed(1)} cm/min`, severity: sev(riseRateSeverity(riseRate)) },
              { key: 'us_quality', label: 'Echo confidence', icon: <Signal size={17} color="#0d9488" />, text: `${Math.round(usQual)}%`, severity: sev(echoConfidenceSeverity(usQual)) }
            ]
          : []),
        ...(fitted('voltage')
          ? [{ key: 'voltage', label: 'AC voltage', icon: <Zap size={17} color="#f59e0b" />, text: `${volt.toFixed(2)} V`, severity: sev(voltageSeverity(volt)) }]
          : []),
        ...(fitted('tilt_switch')
          ? [{ key: 'structure', label: 'Pole structure', icon: <ShieldCheck size={17} color="#14b8a6" />, text: upright === false ? 'Tilted' : upright === true ? 'Upright' : '0', severity: sev(structureSeverity(upright)) }]
          : []),
        { key: 'spikes', label: 'Spikes rejected', icon: <Filter size={17} color="#6366f1" />, text: `${Math.round(spikes)}`, severity: online ? 'normal' : 'offline' },
        ...(fitted('battery') || typeof packet?.battery_pct === 'number' || typeof packet?.battery_v === 'number'
          ? [
              { key: 'battery_pct', label: 'Battery percent', icon: <BatteryCharging size={17} color="#16a34a" />, text: `${Math.round(battPct)}%`, severity: sev(batteryPctSeverity(battPct)) },
              { key: 'battery_v', label: 'Battery voltage', icon: <Battery size={17} color="#16a34a" />, text: `${battV.toFixed(2)} V`, severity: sev(batteryVoltSeverity(battV)) }
            ]
          : [])
      ]
    : [];

  const anyCritical = online && sensorRows.some((r) => r.severity === 'critical');
  const anyWarning = online && !anyCritical && (sensorRows.some((r) => r.severity === 'warning') || Boolean(packet?.is_ml_anomaly));

  const badge = isDown && packet
    ? { cls: 'is-hazard', text: 'TILTED' }
    : anyCritical
      ? { cls: 'is-hazard', text: 'CRITICAL' }
      : anyWarning
        ? { cls: 'is-warning', text: 'WARNING' }
        : online
          ? { cls: 'is-online', text: 'ONLINE' }
          : { cls: 'is-offline', text: 'OFFLINE' };

  const lastSeen = ageSeconds !== null ? relativeAge(ageSeconds) : 'Waiting for data';
  const lastSeenTitle = packet ? new Date(packet.timestamp * 1000).toLocaleString() : 'No packet received from this node yet';
  const meshNodeId = String(packet?.mesh_node_id ?? node.hardware_id ?? 'Not linked');

  const rawScore = packet?.anomaly_score;
  const score = hasSensors && typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : null;

  const action = !online
    ? { cls: 'is-outline', label: 'Check Connection', icon: <RefreshCw size={18} className={checking ? 'nk-fleet-spin' : undefined} />, onClick: run }
    : isRoot
      ? { cls: 'is-navy', label: 'View Live Data', icon: <BarChart3 size={18} />, onClick: () => onSelectPole(id) }
      : { cls: 'is-soft', label: 'View Detailed Analytics', icon: <BarChart3 size={18} />, onClick: () => onSelectPole(id) };

  const relaysOnline = relaySummary?.onlineRelays ?? 0;
  const relaysTotal = relaySummary?.totalRelays ?? 0;

  return (
    <article className={`nk-fleet-card${anyCritical || (isDown && packet) ? ' is-hazard' : anyWarning ? ' is-warning' : ''}`} aria-label={`${name}, ${badge.text.toLowerCase()}`}>
      <header className="nk-fleet-card__head">
        <span className={`nk-pole-tag${anyCritical || (isDown && packet) ? ' nk-pole-tag--critical' : ''}`} aria-hidden="true">
          {node.number}
        </span>
        <div className="nk-fleet-card__title">
          <div className="nk-fleet-card__title-row">
            <h3 title={name}>{name}</h3>
            <span className={`nk-fleet-badge ${badge.cls}`}>
              <i />
              {badge.text}
            </span>
          </div>
          <p>{type}</p>
        </div>
        <div className="nk-fleet-menu" ref={menuRef}>
          <button
            type="button"
            className="nk-fleet-menu__btn"
            aria-label={`Actions for ${name}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls={menuId}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <MoreVertical size={18} />
          </button>
          {menuOpen && (
            <div className="nk-fleet-menu__list" role="menu" id={menuId}>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onSelectPole(id);
                }}
              >
                <ExternalLink size={16} /> Open dashboard graphs
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void run();
                }}
              >
                <RefreshCw size={16} /> Check connection
              </button>
              {site && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onExpandMap(id);
                  }}
                >
                  <Maximize size={16} /> Expand site map
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {site && <FleetMapThumb poleId={id} lat={site.lat} lng={site.lng} online={online} onExpand={() => onExpandMap(id)} />}

      <div className="nk-fleet-meta">
        <div title={lastSeenTitle}>
          <Clock size={18} />
          <div>
            <span>Last Seen</span>
            <strong>{lastSeen}</strong>
          </div>
        </div>
        <div title={packet ? 'Hardware ID reported by the board' : 'Reported with the first packet'}>
          <Network size={18} />
          <div>
            <span>Hardware ID</span>
            <strong>{meshNodeId}</strong>
          </div>
        </div>
      </div>

      {hasSensors ? (
        <section className="nk-fleet-sensors" aria-label="Sensors connectivity">
          <div className="nk-fleet-sensors__head">
            <h4>
              <Activity size={20} strokeWidth={2.4} /> Live Telemetry
            </h4>
            <span className={`nk-fleet-state ${online ? 'is-active' : 'is-inactive'}`}>
              <i />
              {online ? 'Active' : 'Inactive'}
            </span>
          </div>
          <ul>
            {sensorRows.map((r) => (
              <li key={r.key}>
                {r.icon}
                <span className="nk-fleet-sensors__label">{r.label}</span>
                <span
                  className={`nk-fleet-sensors__value val-${r.severity}`}
                  title={!online ? 'Last known value: node is offline' : undefined}
                >
                  {r.text}
                </span>
                <span className={`nk-fleet-dot dot-${r.severity}`} aria-hidden="true" />
              </li>
            ))}
            <li>
              <BarChart3 size={17} color="#db2777" strokeWidth={2.4} />
              <span className="nk-fleet-sensors__label">ML Anomaly Score</span>
              {score !== null ? (
                <span
                  className={`nk-fleet-ml ${!online ? 'is-stale' : packet?.is_ml_anomaly ? 'is-anomaly' : 'is-normal'}`}
                  title={`Isolation Forest risk ${score.toFixed(3)}${online ? '' : ' (last known)'}`}
                >
                  {packet?.is_ml_anomaly ? 'Anomaly' : 'Normal'}, {score.toFixed(2)}
                </span>
              ) : (
                <span className="nk-fleet-sensors__value val-normal">0.00</span>
              )}
              <span className={`nk-fleet-dot ${score !== null ? (online ? (packet?.is_ml_anomaly ? 'dot-critical' : 'dot-normal') : 'dot-offline') : 'dot-normal'}`} aria-hidden="true" />
            </li>
          </ul>
        </section>
      ) : (
        <section className="nk-fleet-sensors" aria-label="Gateway health">
          <div className="nk-fleet-sensors__head">
            <h4>
              <Router size={20} strokeWidth={2.4} /> Gateway Health
            </h4>
            <span className={`nk-fleet-state ${online ? 'is-active' : 'is-inactive'}`}>
              <i />
              {online ? 'Healthy' : 'Offline'}
            </span>
          </div>
          <ul>
            <li>
              <Signal size={17} color="#2563eb" />
              <span className="nk-fleet-sensors__label">Mesh Link</span>
              <span className={`nk-fleet-sensors__value ${online ? 'val-normal' : 'val-offline'}`}>
                {online ? 'Connected' : 'Offline'}
              </span>
              <span className={`nk-fleet-dot ${online ? 'dot-normal' : 'dot-offline'}`} aria-hidden="true" />
            </li>
            <li>
              <Network size={17} color="#0d9488" />
              <span className="nk-fleet-sensors__label">Mesh Nodes</span>
              <span className={`nk-fleet-sensors__value ${online ? 'val-normal' : 'val-offline'}`}>
                {packet?.mesh_nodes ?? relaysOnline}
              </span>
              <span className={`nk-fleet-dot ${online ? 'dot-normal' : 'dot-offline'}`} aria-hidden="true" />
            </li>
            <li>
              <Activity size={17} color="#2563eb" />
              <span className="nk-fleet-sensors__label">Relays Online</span>
              <span className={`nk-fleet-sensors__value ${!online ? 'val-offline' : relaysOnline < relaysTotal ? 'val-warning' : 'val-normal'}`}>
                {relaysOnline} / {relaysTotal}
              </span>
              <span className={`nk-fleet-dot ${!online ? 'dot-offline' : relaysOnline < relaysTotal ? 'dot-warning' : 'dot-normal'}`} aria-hidden="true" />
            </li>
            <li>
              <Clock size={17} color="#6366f1" />
              <span className="nk-fleet-sensors__label">Gateway Uptime</span>
              <span className={`nk-fleet-sensors__value ${online ? 'val-normal' : 'val-offline'}`}>
                {formatUptime(packet?.uptime_s)}
              </span>
              <span className={`nk-fleet-dot ${online ? 'dot-normal' : 'dot-offline'}`} aria-hidden="true" />
            </li>
          </ul>
        </section>
      )}

      <div className="nk-fleet-card__foot">
        {report && (
          <div className="nk-fleet-diag" role="status" aria-live="polite">
            {report.lines.map((line) => (
              <div key={line.text}>
                <i className={line.level} />
                <span>{line.text}</span>
              </div>
            ))}
            <small>Checked {report.checkedAt.toLocaleTimeString()}</small>
          </div>
        )}
        <button type="button" className={`nk-fleet-action ${action.cls}`} onClick={() => void action.onClick()} disabled={checking && !online}>
          {action.icon}
          {checking && !online ? 'Checking' : action.label}
          {online && <ArrowRight size={18} />}
        </button>
      </div>
    </article>
  );
};
