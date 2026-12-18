import React from 'react';
import {
  Activity,
  Battery,
  BatteryCharging,
  Clock,
  Droplets,
  Flame,
  Filter,
  Network,
  Router,
  Ruler,
  ShieldCheck,
  Signal,
  Thermometer,
  TrendingUp,
  Wind,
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
  riseRateSeverity,
  SEVERITY_COLORS,
  structureSeverity,
  voltageSeverity,
  waterDepthSeverity,
  type MetricSeverity
} from '../../../utils/severity';
import { Card } from '../../ui/primitives';
import {
  FIRE_COMBUSTION_ALARM_INDEX,
  FIRE_TEMPERATURE_ALARM_C,
  HUMIDITY_WARNING_PCT,
  MQ2_COMBUSTIBLE_ALARM_PPM,
  MQ135_AIR_QUALITY_ALARM_PPM,
  MQ136_H2S_ALARM_PPM,
  MQ7_CO_ALARM_PPM,
  TEMPERATURE_WARNING_C,
  TILT_ALARM_DEG
} from '../../../constants/hazards';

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

  const reading = (key: keyof TelemetryPacket): number | null => {
    if (!packet || packet.sensors?.[key as string]?.status === 'NOT_CONNECTED') return null;
    const value = packet[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const display = (value: number | null, digits = 1) => value === null ? 'Not Connected' : value.toFixed(digits);
  const depth = reading('water_depth');
  const dist = reading('distance');
  const riseRate = reading('rise_rate');
  const usQual = reading('us_quality');
  const volt = reading('voltage');
  const spikes = reading('spikes_rejected');
  const battPct = reading('battery_pct');
  const battV = reading('battery_v');
  const upright = packet?.is_upright;
  const temperature = reading('temperature');
  const humidity = reading('humidity');
  const mq2 = reading('mq2');
  const mq7 = reading('mq7');
  const mq135 = reading('mq135');
  const mq136 = reading('mq136');
  const tiltAngle = reading('tilt_angle');
  const current = reading('current_a');
  const power = reading('power');
  const energy = reading('energy');
  const frequency = reading('frequency');
  const powerFactor = reading('pf');
  const fireIndex = reading('fire_combustion_index');

  const items: MetricCardItem[] = [
    {
      key: 'water_depth',
      label: 'Water Depth',
      value: display(depth),
      unit: depth === null ? undefined : 'cm',
      hint: depth === null ? 'Not Connected' : `Warning limit ${limit} cm`,
      icon: <Waves size={18} color="#2563eb" />,
      severity: sev(depth === null ? 'normal' : waterDepthSeverity(depth, limit)),
      progressPct: depth === null ? undefined : Math.min(100, Math.round((depth / Math.max(1, limit)) * 100))
    },
    {
      key: 'distance',
      label: 'Distance',
      value: display(dist),
      unit: dist === null ? undefined : 'cm',
      hint: dist === null ? 'Not Connected' : 'Ultrasonic probe clearance',
      icon: <Ruler size={18} color="#0284c7" />,
      severity: sev('normal')
    },
    {
      key: 'rise_rate',
      label: 'Rise Rate',
      value: display(riseRate),
      unit: riseRate === null ? undefined : 'cm/min',
      hint: riseRate === null ? 'Not Connected' : riseRate >= 0.5 ? 'Rapid rise detected' : 'Stable water trend',
      icon: <TrendingUp size={18} color="#2563eb" />,
      severity: sev(riseRate === null ? 'normal' : riseRateSeverity(riseRate))
    },
    {
      key: 'us_quality',
      label: 'Echo Confidence',
      value: display(usQual, 0),
      unit: usQual === null ? undefined : '%',
      hint: usQual === null ? 'Not Connected' : 'Ultrasonic signal quality',
      icon: <Signal size={18} color="#0d9488" />,
      severity: sev(usQual === null ? 'normal' : echoConfidenceSeverity(usQual)),
      progressPct: usQual === null ? undefined : Math.min(100, Math.max(0, Math.round(usQual)))
    },
    {
      key: 'voltage',
      label: 'AC Voltage',
      value: display(volt, 2),
      unit: volt === null ? undefined : 'V',
      hint: volt === null ? 'Not Connected' : volt > 5 ? 'Above 5V safety limit' : 'Leakage probe reading',
      icon: <Zap size={18} color="#f59e0b" />,
      severity: sev(volt === null ? 'normal' : voltageSeverity(volt))
    },
    {
      key: 'temperature',
      label: 'Temperature',
      value: display(temperature),
      unit: temperature === null ? undefined : '°C',
      hint: temperature !== null && temperature >= FIRE_TEMPERATURE_ALARM_C ? 'Fire emergency threshold reached' : `Warning above ${TEMPERATURE_WARNING_C}°C`,
      icon: <Thermometer size={18} color="#ea580c" />,
      severity: sev(temperature !== null && temperature >= FIRE_TEMPERATURE_ALARM_C ? 'critical' : temperature !== null && temperature > TEMPERATURE_WARNING_C ? 'warning' : 'normal')
    },
    {
      key: 'humidity',
      label: 'Humidity',
      value: display(humidity, 0),
      unit: humidity === null ? undefined : '%',
      hint: `Warning above ${HUMIDITY_WARNING_PCT}%`,
      icon: <Droplets size={18} color="#0284c7" />,
      severity: sev(humidity !== null && humidity > HUMIDITY_WARNING_PCT ? 'warning' : 'normal')
    },
    {
      key: 'mq2',
      label: 'Combustible gas / smoke',
      value: display(mq2),
      unit: mq2 === null ? undefined : 'ppm',
      hint: 'Contributes to the fire and combustion index',
      icon: <Flame size={18} color="#ea580c" />,
      severity: sev(mq2 !== null && mq2 > MQ2_COMBUSTIBLE_ALARM_PPM ? 'warning' : 'normal')
    },
    {
      key: 'mq7',
      label: 'Carbon monoxide',
      value: display(mq7),
      unit: mq7 === null ? undefined : 'ppm',
      hint: `Critical above ${MQ7_CO_ALARM_PPM} ppm`,
      icon: <Wind size={18} color="#dc2626" />,
      severity: sev(mq7 !== null && mq7 > MQ7_CO_ALARM_PPM ? 'critical' : 'normal')
    },
    {
      key: 'mq135',
      label: 'Air quality',
      value: display(mq135),
      unit: mq135 === null ? undefined : 'ppm',
      hint: `Warning above ${MQ135_AIR_QUALITY_ALARM_PPM} ppm`,
      icon: <Wind size={18} color="#9333ea" />,
      severity: sev(mq135 !== null && mq135 > MQ135_AIR_QUALITY_ALARM_PPM ? 'warning' : 'normal')
    },
    {
      key: 'mq136',
      label: 'Hydrogen sulfide',
      value: display(mq136),
      unit: mq136 === null ? undefined : 'ppm',
      hint: `Warning above ${MQ136_H2S_ALARM_PPM} ppm`,
      icon: <Wind size={18} color="#dc2626" />,
      severity: sev(mq136 !== null && mq136 > MQ136_H2S_ALARM_PPM ? 'warning' : 'normal')
    },
    {
      key: 'fire_combustion_index',
      label: 'Fire / combustion index',
      value: display(fireIndex),
      unit: fireIndex === null ? undefined : '%',
      hint: `Critical at ${FIRE_COMBUSTION_ALARM_INDEX}%`,
      icon: <Flame size={18} color="#ea580c" />,
      severity: sev(fireIndex !== null && fireIndex >= FIRE_COMBUSTION_ALARM_INDEX ? 'critical' : 'normal')
    },
    {
      key: 'tilt_angle',
      label: 'Tilt angle',
      value: display(tiltAngle),
      unit: tiltAngle === null ? undefined : '°',
      hint: `Critical at ${TILT_ALARM_DEG}°`,
      icon: <ShieldCheck size={18} color="#14b8a6" />,
      severity: sev(tiltAngle !== null && tiltAngle >= TILT_ALARM_DEG ? 'critical' : 'normal')
    },
    {
      key: 'current_a',
      label: 'Current',
      value: display(current, 2),
      unit: current === null ? undefined : 'A',
      hint: 'Electrical meter',
      icon: <Zap size={18} color="#f59e0b" />,
      severity: sev('normal')
    },
    {
      key: 'power',
      label: 'Power',
      value: display(power),
      unit: power === null ? undefined : 'W',
      hint: 'Electrical meter',
      icon: <Zap size={18} color="#f59e0b" />,
      severity: sev('normal')
    },
    {
      key: 'energy',
      label: 'Energy',
      value: display(energy, 2),
      unit: energy === null ? undefined : 'kWh',
      hint: 'Cumulative electrical energy',
      icon: <Zap size={18} color="#f59e0b" />,
      severity: sev('normal')
    },
    {
      key: 'frequency',
      label: 'Frequency',
      value: display(frequency, 1),
      unit: frequency === null ? undefined : 'Hz',
      hint: 'Electrical meter',
      icon: <Activity size={18} color="#6366f1" />,
      severity: sev('normal')
    },
    {
      key: 'pf',
      label: 'Power factor',
      value: display(powerFactor, 2),
      hint: 'Electrical meter',
      icon: <Activity size={18} color="#6366f1" />,
      severity: sev('normal')
    },
    {
      key: 'structure',
      label: 'Pole Structure',
      value: upright === false ? 'Tilted' : upright === true ? 'Upright' : 'Not Connected',
      hint: upright === null || upright === undefined ? 'Not Connected' : upright === false ? 'Physical inspection required' : 'Vertical alignment',
      icon: <ShieldCheck size={18} color="#14b8a6" />,
      severity: sev(upright === null || upright === undefined ? 'normal' : structureSeverity(upright))
    },
    {
      key: 'spikes_rejected',
      label: 'Spikes Rejected',
      value: display(spikes, 0),
      hint: spikes === null ? 'Not Connected' : 'Edge Hampel filter count',
      icon: <Filter size={18} color="#6366f1" />,
      severity: online ? 'normal' : 'offline'
    },
    {
      key: 'battery_pct',
      label: 'Battery Percent',
      value: display(battPct, 0),
      unit: battPct === null ? undefined : '%',
      hint: battPct !== null && battPct < 20 && online ? 'Low battery warning' : battPct === null ? 'Not Connected' : 'LiPo charge state',
      icon: <BatteryCharging size={18} color="#16a34a" />,
      severity: sev(battPct === null ? 'normal' : batteryPctSeverity(battPct)),
      progressPct: battPct === null ? undefined : Math.min(100, Math.max(0, Math.round(battPct)))
    },
    {
      key: 'battery_v',
      label: 'Battery Voltage',
      value: display(battV, 2),
      unit: battV === null ? undefined : 'V',
      hint: battV === null ? 'Not Connected' : '3.30V empty to 4.20V full',
      icon: <Battery size={18} color="#16a34a" />,
      severity: sev(battV === null ? 'normal' : batteryVoltSeverity(battV))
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
