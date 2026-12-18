import React from 'react';
import { Wifi, WifiOff, MapPin, BarChart3, Zap, Droplet, Gauge, Signal, CircleDashed, ExternalLink, ArrowRight } from 'lucide-react';
import type { PoleId, PoleState, TelemetryPacket } from '../../types/telemetry';
import type { PoleGeoConfig } from '../../constants/mapConfig';

interface MapNodeDetailsProps {
  selectedPole: PoleGeoConfig;
  selectedPacket: TelemetryPacket | null;
  poleState: PoleState | null;
  statusInfo: { label: string; color: string; bg: string; border: string };
  onSelectPole: (poleId: PoleId) => void;
}

const NAVY = '#0f172a';
const MUTED = '#475569';
const GREEN = '#16a34a';
const RED = '#dc2626';

const card: React.CSSProperties = {
  backgroundColor: '#ffffff',
  border: '1px solid #e2e8f0',
  borderRadius: '8px',
  boxShadow: '0 6px 20px rgba(15, 45, 90, 0.07)',
  padding: '14px 16px'
};

const sectionTitle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  fontSize: '17px',
  fontWeight: 700,
  color: NAVY,
  margin: '0 0 6px'
};

const row: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px',
  padding: '8px 2px',
  fontSize: '15px',
  color: NAVY
};

const sensorValue = (pkt: TelemetryPacket | null, key: 'voltage' | 'water_depth' | 'battery_pct' | 'battery_v' | 'us_quality'): number => {
  if (!pkt) return 0;
  const v = pkt[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
};

const formatLastSeen = (ts: number) => {
  const d = new Date(ts * 1000);
  const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `${date}, ${time}`;
};

const coords = (p: PoleGeoConfig) => `${Math.abs(p.lat).toFixed(4)}° ${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lng).toFixed(4)}° ${p.lng >= 0 ? 'E' : 'W'}`;

export const MapNodeDetails: React.FC<MapNodeDetailsProps> = ({ selectedPole, selectedPacket, poleState, statusInfo, onSelectPole }) => {
  const pole = selectedPole;
  const online = Boolean(selectedPacket) && poleState?.isOffline === false;
  const hazard = online && statusInfo.label !== 'Normal' ? statusInfo : null;

  const voltage = sensorValue(selectedPacket, 'voltage');
  const depth = sensorValue(selectedPacket, 'water_depth');
  const batteryPct = sensorValue(selectedPacket, 'battery_pct');
  const batteryV = sensorValue(selectedPacket, 'battery_v');
  const echoConf = sensorValue(selectedPacket, 'us_quality');
  const upright = selectedPacket?.is_upright ?? null;
  const meshStatus = !selectedPacket ? (online ? 'Connected' : 'No packets received') : online ? 'Connected' : `Lost ${poleState?.secondsSince ?? '?'} s ago`;

  const valueStyle = (ok: boolean | null): React.CSSProperties => ({
    fontWeight: 600,
    color: ok === null ? MUTED : ok ? GREEN : RED,
    fontStyle: ok === null ? 'italic' : 'normal',
    textAlign: 'right'
  });

  return (
    <aside aria-label={`${pole.name} inspection`} style={{ display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 }}>
      {/* Navy identity header */}
      <div
        style={{
          borderRadius: '8px',
          padding: '18px 18px',
          background: 'linear-gradient(135deg, #0b1d3d 0%, #10294f 60%, #14315d 100%)',
          color: '#ffffff',
          display: 'flex',
          alignItems: 'center',
          gap: '14px',
          boxShadow: '0 10px 24px rgba(10, 31, 58, 0.3)'
        }}
      >
        <span
          style={{
            width: '58px',
            height: '58px',
            borderRadius: '50%',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: online ? 'radial-gradient(circle, rgba(34,197,94,0.35), rgba(34,197,94,0.08))' : 'rgba(148,163,184,0.18)',
            color: online ? '#22c55e' : '#94a3b8'
          }}
        >
          {online ? <Wifi size={32} strokeWidth={2.6} /> : <WifiOff size={30} strokeWidth={2.4} />}
        </span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, fontSize: '21px', fontWeight: 700, lineHeight: 1.2 }}>{pole.name}</h3>
            <span
              style={{
                padding: '4px 12px',
                borderRadius: '9999px',
                fontSize: '13px',
                fontWeight: 800,
                letterSpacing: '0.02em',
                backgroundColor: online ? '#bbf7d0' : '#fecaca',
                color: online ? '#14532d' : '#7f1d1d'
              }}
            >
              {online ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
          <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '14.5px', color: '#dbe7ff' }} title="Configured installation coordinates">
            <MapPin size={16} fill="#ffffff" color="#10294f" />
            {coords(pole)}
          </div>
          {hazard && (
            <div style={{ marginTop: '8px', display: 'inline-block', padding: '3px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 700, backgroundColor: hazard.bg, color: hazard.color, border: `1px solid ${hazard.border}` }}>
              {hazard.label}
            </div>
          )}
        </div>
      </div>

      {/* Live telemetry */}
      <section style={card} aria-label="Live telemetry">
        <h4 style={sectionTitle}>
          <BarChart3 size={21} color={NAVY} strokeWidth={2.6} /> Live Telemetry
        </h4>
        <div style={{ ...row, borderBottom: '1px solid #eef2f7' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '12px' }}>
            <Zap size={19} color="#f59e0b" fill="#f59e0b" /> AC Voltage
          </span>
          <span style={{ fontWeight: 600 }}>{voltage.toFixed(2)} V</span>
        </div>
        <div style={{ ...row, borderBottom: '1px solid #eef2f7' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '12px' }}>
            <Droplet size={19} color="#2563eb" fill="#2563eb" /> Water Depth
          </span>
          <span style={{ fontWeight: 600 }}>{depth.toFixed(1)} cm</span>
        </div>
        <div style={{ ...row, borderBottom: '1px solid #eef2f7' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '12px' }}>
            <Gauge size={19} color={MUTED} /> Pole Structure
          </span>
          <span style={valueStyle(upright)}>{upright === false ? 'Tilted' : upright === true ? 'Upright' : '0'}</span>
        </div>
        <div style={{ ...row, borderBottom: '1px solid #eef2f7' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '12px' }}>
            <Signal size={19} color="#0d9488" /> Echo Confidence
          </span>
          <span style={{ fontWeight: 600 }}>{Math.round(echoConf)}%</span>
        </div>
        <div style={{ ...row, borderBottom: '1px solid #eef2f7' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '12px' }}>
            <Zap size={19} color={GREEN} /> Battery
          </span>
          <span style={{ fontWeight: 600 }}>{Math.round(batteryPct)}% ({batteryV.toFixed(2)} V)</span>
        </div>
        <div style={row}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '12px' }}>
            <Signal size={19} color={online ? GREEN : MUTED} strokeWidth={2.6} /> Mesh Status
          </span>
          <span style={valueStyle(selectedPacket ? online : null)}>{meshStatus}</span>
        </div>
      </section>

      {/* Coverage */}
      <section style={card} aria-label="Coverage details">
        <h4 style={sectionTitle}>
          <CircleDashed size={21} color="#2563eb" strokeWidth={2.4} /> Coverage Details
        </h4>
        <div style={{ ...row, padding: '6px 2px', borderBottom: '1px solid #eef2f7' }}>
          <span>Coverage Radius</span>
          <span style={{ fontWeight: 600 }}>{pole.coverageRadius} m</span>
        </div>
        <div style={{ ...row, padding: '6px 2px' }}>
          <span>Mesh Protocol</span>
          <span style={{ fontWeight: 600, color: '#2563eb' }}>painlessMesh 2.4 GHz</span>
        </div>
      </section>

      {/* Pole details */}
      <section style={card} aria-label="Node details">
        <h4 style={sectionTitle}>
          <MapPin size={21} color={NAVY} fill={NAVY} stroke="#ffffff" /> Node details
        </h4>
        <div style={{ ...row, padding: '4px 2px', fontSize: '14.5px' }}>
          <span style={{ color: MUTED }}>Node number</span>
          <span style={{ fontWeight: 600 }}>{pole.number}</span>
        </div>
        <div style={{ ...row, padding: '4px 2px', fontSize: '14.5px' }}>
          <span style={{ color: MUTED }}>Role</span>
          <span style={{ fontWeight: 600, textAlign: 'right' }}>{pole.role}</span>
        </div>
        <div style={{ ...row, padding: '4px 2px', fontSize: '14.5px' }}>
          <span style={{ color: MUTED }}>Coordinates</span>
          <span style={{ fontWeight: 600 }}>{coords(pole)}</span>
        </div>
        <div style={{ ...row, padding: '4px 2px', fontSize: '14.5px' }}>
          <span style={{ color: MUTED }}>Last Seen</span>
          <span style={{ fontWeight: 600, color: selectedPacket ? NAVY : MUTED }}>{selectedPacket ? formatLastSeen(selectedPacket.timestamp) : 'Never'}</span>
        </div>
      </section>

      <button
        type="button"
        onClick={() => onSelectPole(pole.id as PoleId)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '10px',
          padding: '14px',
          borderRadius: '8px',
          border: 'none',
          background: 'linear-gradient(135deg, #0b1d3d, #14315d)',
          color: '#ffffff',
          fontSize: '16px',
          fontWeight: 600,
          cursor: 'pointer',
          boxShadow: '0 8px 20px rgba(10, 31, 58, 0.28)'
        }}
      >
        <ExternalLink size={18} /> View Full Details <ArrowRight size={18} />
      </button>
    </aside>
  );
};
