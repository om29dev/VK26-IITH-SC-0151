import React from 'react';
import {
  Activity,
  Battery,
  BatteryCharging,
  Clock,
  Filter,
  Network,
  Router,
  Ruler,
  ShieldCheck,
  Signal,
  TrendingUp,
  Waves,
  Zap
} from 'lucide-react';
import type { PoleId, PoleState, TelemetryPacket } from '../../../types/telemetry';
import { nodeTitle, type NodeInfo } from '../../../state/nodes';
import { DEFAULT_FLOOD_WARNING_CM } from '../../../constants/hazards';
import {
  batteryPctSeverity,
  batteryVoltSeverity,
  echoConfidenceSeverity,
  formatUptime,
  numOrZero,
  riseRateSeverity,
  SEVERITY_COLORS,
  structureSeverity,
  voltageSeverity,
  waterDepthSeverity,
  type MetricSeverity
} from '../../../utils/severity';
import { Card } from '../../ui/primitives';

interface NodeTelemetryGridProps {
  node: NodeInfo;
  nodes?: NodeInfo[];
  onSelectPole?: (id: PoleId) => void;
  packet: TelemetryPacket | null;
  state?: PoleState;
  thresholdCm?: number | null;
  relaySummary?: { onlineRelays: number; totalRelays: number };
}

interface MetricCardItem {
  key: string;
  label: string;
  value: string;
  unit?: string;
  hint: string;
  icon: React.ReactNode;
  severity: MetricSeverity;
  progressPct?: number;
}

export const NodeTelemetryGrid: React.FC<NodeTelemetryGridProps> = ({
  node,
  nodes = [],
  onSelectPole,
  packet,
  state,
  thresholdCm,
  relaySummary
}) => {
  const online = state?.isOffline === false;
  const hasSensors = node.sensors.length > 0;
  const limit = thresholdCm ?? DEFAULT_FLOOD_WARNING_CM;

  const sev = (s: MetricSeverity): MetricSeverity => (!online ? 'offline' : s);

  const nodeSwitcher = nodes.length > 1 && onSelectPole && (
    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
      {nodes.map((n) => {
        const active = n.uid === node.uid;
        return (
          <button
            key={n.uid}
            type="button"
            onClick={() => onSelectPole(n.uid)}
            style={{
              padding: '4px 10px',
              borderRadius: '9999px',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
              border: active ? '1px solid #2563eb' : '1px solid #e2e8f0',
              backgroundColor: active ? '#2563eb' : '#ffffff',
              color: active ? '#ffffff' : '#334155'
            }}
          >
            Node {n.number}
          </button>
        );
      })}
    </div>
  );

  if (!hasSensors) {
    const relaysOnline = relaySummary?.onlineRelays ?? 0;
    const relaysTotal = relaySummary?.totalRelays ?? 0;
    const gatewayCards: MetricCardItem[] = [
      {
        key: 'gw_status',
        label: 'Gateway Link',
        value: online ? 'Connected' : 'Offline',
        hint: online ? 'Receiving mesh traffic' : 'No recent heartbeat',
        icon: <Signal size={18} color="#2563eb" />,
        severity: online ? 'normal' : 'offline'
      },
      {
        key: 'gw_nodes',
        label: 'Mesh Nodes',
        value: String(packet?.mesh_nodes ?? relaysOnline),
        hint: 'Active peers in mesh',
        icon: <Network size={18} color="#0d9488" />,
        severity: online ? 'normal' : 'offline'
      },
      {
        key: 'gw_relays',
        label: 'Relays Online',
        value: `${relaysOnline} / ${relaysTotal}`,
        hint: `Network ${node.network} relays`,
        icon: <Activity size={18} color="#2563eb" />,
        severity: !online ? 'offline' : relaysOnline < relaysTotal ? 'warning' : 'normal'
      },
      {
        key: 'gw_uptime',
        label: 'Gateway Uptime',
        value: formatUptime(packet?.uptime_s),
        hint: 'Since last board boot',
        icon: <Clock size={18} color="#6366f1" />,
        severity: online ? 'normal' : 'offline'
      }
    ];

    return (
      <Card
        title={`${nodeTitle(node)} - Gateway Health`}
        icon={<Router size={20} />}
        action={
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            {nodeSwitcher}
            <span
              style={{
                padding: '3px 10px',
                borderRadius: '9999px',
                fontSize: '12px',
                fontWeight: 700,
                backgroundColor: online ? SEVERITY_COLORS.normal.bg : SEVERITY_COLORS.offline.bg,
                color: online ? SEVERITY_COLORS.normal.text : SEVERITY_COLORS.offline.text
              }}
            >
              {online ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
        }
      >
        <div className="nk-telemetry-grid nk-telemetry-grid--gateway">
          {gatewayCards.map((item) => {
            const palette = SEVERITY_COLORS[item.severity];
            return (
              <div key={item.key} className="nk-metric-tile" style={{ borderColor: palette.border }}>
                <div className="nk-metric-tile__top">
                  <span className="nk-metric-tile__label">{item.label}</span>
                  {item.icon}
                </div>
                <div className="nk-metric-tile__val" style={{ color: palette.text }}>
                  {item.value}
                </div>
                <div className="nk-metric-tile__hint">{item.hint}</div>
              </div>
            );
          })}
        </div>
      </Card>
    );
  }

  const depth = numOrZero(packet, 'water_depth');
  const dist = numOrZero(packet, 'distance');
  const riseRate = numOrZero(packet, 'rise_rate');
  const usQual = numOrZero(packet, 'us_quality');
  const volt = numOrZero(packet, 'voltage');
  const spikes = numOrZero(packet, 'spikes_rejected');
  const battPct = numOrZero(packet, 'battery_pct');
  const battV = numOrZero(packet, 'battery_v');
  const upright = packet?.is_upright;

  const items: MetricCardItem[] = [
    {
      key: 'water_depth',
      label: 'Water Depth',
      value: depth.toFixed(1),
      unit: 'cm',
      hint: `Warning limit ${limit} cm`,
      icon: <Waves size={18} color="#2563eb" />,
      severity: sev(waterDepthSeverity(depth, limit)),
      progressPct: Math.min(100, Math.round((depth / Math.max(1, limit)) * 100))
    },
    {
      key: 'distance',
      label: 'Distance',
      value: dist.toFixed(1),
      unit: 'cm',
      hint: 'Ultrasonic probe clearance',
      icon: <Ruler size={18} color="#0284c7" />,
      severity: sev('normal')
    },
    {
      key: 'rise_rate',
      label: 'Rise Rate',
      value: riseRate.toFixed(1),
      unit: 'cm/min',
      hint: riseRate >= 0.5 ? 'Rapid rise detected' : 'Stable water trend',
      icon: <TrendingUp size={18} color="#2563eb" />,
      severity: sev(riseRateSeverity(riseRate))
    },
    {
      key: 'us_quality',
      label: 'Echo Confidence',
      value: String(Math.round(usQual)),
      unit: '%',
      hint: 'Ultrasonic signal quality',
      icon: <Signal size={18} color="#0d9488" />,
      severity: sev(echoConfidenceSeverity(usQual)),
      progressPct: Math.min(100, Math.max(0, Math.round(usQual)))
    },
    {
      key: 'voltage',
      label: 'AC Voltage',
      value: volt.toFixed(2),
      unit: 'V',
      hint: volt > 5 ? 'Above 5V safety limit' : 'Leakage probe reading',
      icon: <Zap size={18} color="#f59e0b" />,
      severity: sev(voltageSeverity(volt))
    },
    {
      key: 'structure',
      label: 'Pole Structure',
      value: upright === false ? 'Tilted' : upright === true ? 'Upright' : '0',
      hint: upright === false ? 'Physical inspection required' : 'Vertical alignment',
      icon: <ShieldCheck size={18} color="#14b8a6" />,
      severity: sev(structureSeverity(upright))
    },
    {
      key: 'spikes_rejected',
      label: 'Spikes Rejected',
      value: String(Math.round(spikes)),
      hint: 'Edge Hampel filter count',
      icon: <Filter size={18} color="#6366f1" />,
      severity: online ? 'normal' : 'offline'
    },
    {
      key: 'battery_pct',
      label: 'Battery Percent',
      value: String(Math.round(battPct)),
      unit: '%',
      hint: battPct < 20 && online ? 'Low battery warning' : 'LiPo charge state',
      icon: <BatteryCharging size={18} color="#16a34a" />,
      severity: sev(batteryPctSeverity(battPct)),
      progressPct: Math.min(100, Math.max(0, Math.round(battPct)))
    },
    {
      key: 'battery_v',
      label: 'Battery Voltage',
      value: battV.toFixed(2),
      unit: 'V',
      hint: '3.30V empty to 4.20V full',
      icon: <Battery size={18} color="#16a34a" />,
      severity: sev(batteryVoltSeverity(battV))
    },
    {
      key: 'uptime_s',
      label: 'Node Uptime',
      value: formatUptime(packet?.uptime_s),
      hint: online ? 'Active runtime since boot' : 'Waiting for telemetry',
      icon: <Clock size={18} color="#2563eb" />,
      severity: online ? 'normal' : 'offline'
    }
  ];

  return (
    <Card
      title={`${nodeTitle(node)} - Live Telemetry`}
      icon={<Activity size={20} />}
      action={
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {nodeSwitcher}
          <span
            style={{
              padding: '3px 10px',
              borderRadius: '9999px',
              fontSize: '12px',
              fontWeight: 700,
              backgroundColor: online ? SEVERITY_COLORS.normal.bg : SEVERITY_COLORS.offline.bg,
              color: online ? SEVERITY_COLORS.normal.text : SEVERITY_COLORS.offline.text
            }}
          >
            {online ? 'ONLINE' : 'OFFLINE'}
          </span>
        </div>
      }
    >
      <div className="nk-telemetry-grid">
        {items.map((item) => {
          const palette = SEVERITY_COLORS[item.severity];
          return (
            <div key={item.key} className="nk-metric-tile" style={{ borderColor: item.severity === 'normal' ? '#e2e8f0' : palette.border }}>
              <div className="nk-metric-tile__top">
                <span className="nk-metric-tile__label">{item.label}</span>
                {item.icon}
              </div>
              <div className="nk-metric-tile__val" style={{ color: palette.text }}>
                {item.value}
                {item.unit && <span className="nk-metric-tile__unit">{item.unit}</span>}
              </div>
              {item.progressPct !== undefined && (
                <div className="nk-metric-tile__bar" aria-hidden="true">
                  <div style={{ width: `${item.progressPct}%`, backgroundColor: palette.dot }} />
                </div>
              )}
              <div className="nk-metric-tile__hint">{item.hint}</div>
            </div>
          );
        })}
      </div>
    </Card>
  );
};
