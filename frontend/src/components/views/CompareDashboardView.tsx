import React, { useMemo, useState } from 'react';
import type { PoleId, TelemetryPacket, TimeRangeOption, PoleState } from '../../types/telemetry';
import { pairByTime } from '../../utils/telemetrySeries';
import { tiltSwitchText } from '../../utils/tilt';
import { nodeTitle, useNodes, type NodeInfo, type SensorKind } from '../../state/nodes';
import {
  FIRE_COMBUSTION_ALARM_INDEX,
  FIRE_TEMPERATURE_ALARM_C,
  MQ2_COMBUSTIBLE_ALARM_PPM,
  MQ7_CO_ALARM_PPM,
  TILT_ALARM_DEG,
  VOLTAGE_ALARM_V
} from '../../constants/hazards';
import { CompareChartCard, type ComparePoint } from '../charts/CompareChartCard';
import { CompareControlsBar } from '../compare/CompareControlsBar';
import { CompareMatrixTable, type ComparisonCell, type ComparisonMetricRow } from '../compare/CompareMatrixTable';
import { EmptyState } from '../ui/primitives';

interface CompareDashboardViewProps {
  latestByNode: Record<number, TelemetryPacket | null>;
  telemetryHistory: TelemetryPacket[];
  historicalData: TelemetryPacket[];
  timeRange: TimeRangeOption;
  onTimeRangeChange: (range: TimeRangeOption) => void;
  poleStateMap: Record<number, PoleState>;
}

type NumericKey =
  | 'water_depth'
  | 'distance'
  | 'rise_rate'
  | 'us_quality'
  | 'voltage'
  | 'temperature'
  | 'humidity'
  | 'current_a'
  | 'power'
  | 'energy'
  | 'frequency'
  | 'pf'
  | 'mq2'
  | 'mq7'
  | 'mq135'
  | 'mq136'
  | 'tilt_angle'
  | 'fire_combustion_index'
  | 'spikes_rejected'
  | 'battery_pct'
  | 'battery_v'
  | 'anomaly_score';

interface Metric {
  key: NumericKey;
  label: string;
  unit: string;
  digits: number;
  /** Sensors that provide this reading. None means every node has it. */
  sensors: SensorKind[];
  hazard?: (value: number) => boolean;
  chart?: boolean;
}

const METRICS: Metric[] = [
  { key: 'temperature', label: 'Temperature', unit: '°C', digits: 1, sensors: ['dht11'], hazard: (v) => v >= FIRE_TEMPERATURE_ALARM_C, chart: true },
  { key: 'humidity', label: 'Humidity', unit: '%', digits: 0, sensors: ['dht11'] },
  { key: 'water_depth', label: 'Water depth', unit: 'cm', digits: 1, sensors: ['water_depth'] },
  { key: 'distance', label: 'Distance', unit: 'cm', digits: 1, sensors: ['water_depth'] },
  { key: 'rise_rate', label: 'Rise rate', unit: 'cm/min', digits: 1, sensors: ['water_depth'] },
  { key: 'us_quality', label: 'Echo confidence', unit: '%', digits: 0, sensors: ['water_depth'] },
  { key: 'voltage', label: 'AC voltage', unit: 'V', digits: 2, sensors: ['voltage'], hazard: (v) => v > VOLTAGE_ALARM_V },
  { key: 'current_a', label: 'Current', unit: 'A', digits: 2, sensors: ['pzem'] },
  { key: 'power', label: 'Power', unit: 'W', digits: 1, sensors: ['pzem'] },
  { key: 'energy', label: 'Energy', unit: 'kWh', digits: 2, sensors: ['pzem'] },
  { key: 'frequency', label: 'Frequency', unit: 'Hz', digits: 1, sensors: ['pzem'] },
  { key: 'pf', label: 'Power factor', unit: '', digits: 2, sensors: ['pzem'] },
  { key: 'mq2', label: 'Combustible gas / smoke', unit: 'ppm', digits: 1, sensors: ['mq2'], hazard: (v) => v > MQ2_COMBUSTIBLE_ALARM_PPM, chart: true },
  { key: 'mq7', label: 'Carbon monoxide', unit: 'ppm', digits: 1, sensors: ['mq7'], hazard: (v) => v > MQ7_CO_ALARM_PPM },
  { key: 'mq135', label: 'Air quality', unit: 'ppm', digits: 1, sensors: ['mq135'] },
  { key: 'mq136', label: 'Hydrogen sulfide', unit: 'ppm', digits: 1, sensors: ['mq136'] },
  { key: 'tilt_angle', label: 'Tilt angle', unit: '°', digits: 1, sensors: ['imu'], hazard: (v) => v >= TILT_ALARM_DEG, chart: true },
  {
    key: 'fire_combustion_index',
    label: 'Fire / combustion index',
    unit: '%',
    digits: 1,
    sensors: ['dht11', 'mq2', 'mq7'],
    hazard: (v) => v >= FIRE_COMBUSTION_ALARM_INDEX
  },
  { key: 'spikes_rejected', label: 'Spikes rejected', unit: '', digits: 0, sensors: [] },
  { key: 'battery_pct', label: 'Battery percent', unit: '%', digits: 0, sensors: ['battery'] },
  { key: 'battery_v', label: 'Battery voltage', unit: 'V', digits: 2, sensors: ['battery'] },
  { key: 'anomaly_score', label: 'Anomaly score', unit: '', digits: 3, sensors: [] }
];

const carries = (node: NodeInfo | undefined, sensors: SensorKind[]) =>
  sensors.length === 0 || Boolean(node?.sensors.some((s) => sensors.includes(s)));

const cellFor = (metric: Metric, node: NodeInfo | undefined, pkt: TelemetryPacket | null): ComparisonCell => {
  if (!pkt || !carries(node, metric.sensors)) return { text: 'Not Connected', value: null };
  const raw = pkt?.[metric.key];
  const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  if (value === null) return { text: 'Not Connected', value: null };
  return {
    text: `${value.toFixed(metric.digits)}${metric.unit ? ` ${metric.unit}` : ''}`.trim(),
    value,
    hazard: metric.hazard?.(value)
  };
};

export const CompareDashboardView: React.FC<CompareDashboardViewProps> = ({
  latestByNode,
  telemetryHistory,
  historicalData,
  timeRange,
  onTimeRangeChange,
  poleStateMap
}) => {
  const nodes = useNodes();
  const [pickedA, setPickedA] = useState<PoleId | null>(null);
  const [pickedB, setPickedB] = useState<PoleId | null>(null);

  const nodeA = nodes.find((n) => n.uid === pickedA) ?? nodes[0];
  const nodeB = nodes.find((n) => n.uid === pickedB) ?? nodes.find((n) => n.uid !== nodeA?.uid) ?? nodes[0];
  const uidA = nodeA?.uid ?? 0;
  const uidB = nodeB?.uid ?? 0;

  const series = useMemo(() => {
    const live = timeRange === 'realtime';
    // Live packets arrive a second or two apart; history is already bucketed
    const paired = pairByTime(live ? telemetryHistory : historicalData, uidA, uidB, live ? 5 : 1);
    const samples = live ? paired.slice(-40) : paired;
    const format: Intl.DateTimeFormatOptions = live
      ? { hour: '2-digit', minute: '2-digit', second: '2-digit' }
      : { hour: '2-digit', minute: '2-digit' };
    return (key: NumericKey): ComparePoint[] =>
      samples.map(({ timestamp, a, b }) => ({
        timestamp,
        timeLabel: new Date(timestamp * 1000).toLocaleTimeString([], format),
        valA: a?.[key] ?? null,
        valB: b?.[key] ?? null
      }));
  }, [uidA, uidB, timeRange, telemetryHistory, historicalData]);

  if (!nodeA || !nodeB) {
    return <EmptyState title="No nodes to compare" detail="Add nodes in Site Setup first." minHeight={240} />;
  }

  const latestA = latestByNode[uidA] ?? null;
  const latestB = latestByNode[uidB] ?? null;
  const shown = METRICS.filter((m) => carries(nodeA, m.sensors) || carries(nodeB, m.sensors));

  const status = (uid: number): ComparisonCell => {
    const state = poleStateMap[uid];
    return { text: !state || state.isOffline ? 'Offline' : 'Online' };
  };
  const tilt = (pkt: TelemetryPacket | null): ComparisonCell => ({ text: tiltSwitchText(pkt), hazard: pkt?.is_upright === false });

  const rows: ComparisonMetricRow[] = [
    { key: 'status', label: 'Status', unit: '', a: status(uidA), b: status(uidB) },
    { key: 'tilt', label: 'Pole structure', unit: '', a: tilt(latestA), b: tilt(latestB) },
    ...shown.map((m) => ({ key: m.key, label: m.label, unit: m.unit, a: cellFor(m, nodeA, latestA), b: cellFor(m, nodeB, latestB) }))
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      <CompareControlsBar
        poleA={uidA}
        poleB={uidB}
        onSelectPoleA={setPickedA}
        onSelectPoleB={setPickedB}
        onSwapPoles={() => {
          setPickedA(uidB);
          setPickedB(uidA);
        }}
        timeRange={timeRange}
        onTimeRangeChange={onTimeRangeChange}
        poleStateMap={poleStateMap}
      />

      <CompareMatrixTable titleA={nodeTitle(nodeA)} titleB={nodeTitle(nodeB)} rows={rows} />

      <div className="nk-grid-2">
        {shown.filter((m) => m.chart !== false).map((m) => (
          <CompareChartCard key={m.key} title={m.label} unit={m.unit} nameA={nodeTitle(nodeA)} nameB={nodeTitle(nodeB)} data={series(m.key)} />
        ))}
      </div>
    </div>
  );
};
