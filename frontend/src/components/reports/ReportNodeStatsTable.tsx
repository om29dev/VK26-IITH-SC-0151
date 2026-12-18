import React from 'react';
import type { PoleId } from '../../types/telemetry';
import { nodeTitle, useNodes } from '../../state/nodes';

export interface MetricStat {
  min: number | null;
  max: number | null;
  avg: number | null;
}

export interface PoleStatSummary {
  sample_count: number;
  tilt_incidents: number;
  ml_anomalies?: number;
  max_anomaly_score?: number | null;
  water_depth: MetricStat;
  voltage: MetricStat;
  temperature?: MetricStat;
  humidity?: MetricStat;
  current_a?: MetricStat;
  power?: MetricStat;
  energy?: MetricStat;
  frequency?: MetricStat;
  pf?: MetricStat;
  mq2?: MetricStat;
  mq7?: MetricStat;
  mq135?: MetricStat;
  mq136?: MetricStat;
  tilt_angle?: MetricStat;
  fire_combustion_index?: MetricStat;
  battery_pct?: MetricStat;
  us_quality?: MetricStat;
}

interface ReportNodeStatsTableProps {
  statsData: Record<number, PoleStatSummary>;
  selectedPole: PoleId | 'all';
}

export const ReportNodeStatsTable: React.FC<ReportNodeStatsTableProps> = ({
  statsData,
  selectedPole
}) => {
  const nodes = useNodes().filter((n) => selectedPole === 'all' || n.uid === selectedPole);
  const range = (stat: MetricStat | undefined, unit: string, digits = 1) => {
    if (!stat || [stat.min, stat.avg, stat.max].every((value) => value === null)) return 'Not Connected';
    const values = [stat.min, stat.avg, stat.max].map((value) => value === null ? 'Not Connected' : value.toFixed(digits));
    return `${values.join(' / ')} ${unit}`.trim();
  };
  const averages = (items: Array<[string, MetricStat | undefined, string, number?]>) => {
    if (items.every(([, stat]) => stat?.avg === null || stat?.avg === undefined)) return 'Not Connected';
    return items
      .map(([label, stat, unit, digits = 1]) => `${label}: ${stat?.avg === null || stat?.avg === undefined ? 'Not Connected' : `${stat.avg.toFixed(digits)}${unit}`}`)
      .join(' / ');
  };
  return (
    <div className="print-avoid-break">
      <h3 style={{ fontSize: '15px', fontWeight: '700', color: '#0f172a', marginBottom: '12px' }}>
        1. Statistical Sensor Distribution per Node
      </h3>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
          <thead>
            <tr style={{ backgroundColor: '#f8fafc', borderBottom: '2px solid #f1f5f9', color: '#475569' }}>
              <th style={{ padding: '10px 12px' }}>Node</th>
              <th style={{ padding: '10px 12px' }}>Samples</th>
              <th style={{ padding: '10px 12px' }}>AC Voltage (V) [Min / Avg / Max]</th>
              <th style={{ padding: '10px 12px' }}>Water Depth (cm) [Min / Avg / Max]</th>
              <th style={{ padding: '10px 12px' }}>Temperature (°C) [Min / Avg / Max]</th>
              <th style={{ padding: '10px 12px' }}>Humidity (%) [Min / Avg / Max]</th>
              <th style={{ padding: '10px 12px' }}>Gas averages (MQ2 / MQ7 / MQ135 / MQ136)</th>
              <th style={{ padding: '10px 12px' }}>Electrical averages (A / W / kWh / Hz / PF)</th>
              <th style={{ padding: '10px 12px' }}>Tilt angle / Fire index averages</th>
              <th style={{ padding: '10px 12px' }}>Battery (%) [Min / Avg]</th>
              <th style={{ padding: '10px 12px' }}>Tilt Incidents</th>
            </tr>
          </thead>
          <tbody>
            {nodes.map((node) => {
              const pData = statsData[node.uid];

              return (
                <tr key={node.uid} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '12px', fontWeight: '700', color: '#0f172a' }}>
                    {nodeTitle(node)}
                  </td>
                  <td style={{ padding: '12px', color: '#64748b' }}>
                    {pData?.sample_count ? pData.sample_count.toLocaleString() : '0'}
                  </td>
                  <td style={{ padding: '12px' }}>
                    {range(pData?.voltage, 'V')}
                  </td>
                  <td style={{ padding: '12px' }}>
                    {range(pData?.water_depth, 'cm')}
                  </td>
                  <td style={{ padding: '12px' }}>
                    {range(pData?.temperature, '°C')}
                  </td>
                  <td style={{ padding: '12px' }}>
                    {range(pData?.humidity, '%', 0)}
                  </td>
                  <td style={{ padding: '12px' }}>
                    {averages([
                      ['MQ2', pData?.mq2, ' ppm'],
                      ['MQ7', pData?.mq7, ' ppm'],
                      ['MQ135', pData?.mq135, ' ppm'],
                      ['MQ136', pData?.mq136, ' ppm']
                    ])}
                  </td>
                  <td style={{ padding: '12px' }}>
                    {averages([
                      ['Current', pData?.current_a, ' A', 2],
                      ['Power', pData?.power, ' W'],
                      ['Energy', pData?.energy, ' kWh', 2],
                      ['Frequency', pData?.frequency, ' Hz'],
                      ['PF', pData?.pf, '', 2]
                    ])}
                  </td>
                  <td style={{ padding: '12px' }}>
                    {averages([
                      ['Angle', pData?.tilt_angle, '°'],
                      ['Fire', pData?.fire_combustion_index, '%']
                    ])}
                  </td>
                  <td style={{ padding: '12px' }}>
                    {pData?.battery_pct?.min === null || pData?.battery_pct?.avg === null || !pData?.battery_pct
                      ? 'Not Connected'
                      : `${Math.round(pData.battery_pct.min)}% / ${Math.round(pData.battery_pct.avg)}%`}
                  </td>
                  <td style={{ padding: '12px', fontWeight: '600', color: pData?.tilt_incidents ? '#dc2626' : '#059669' }}>
                    {pData?.tilt_incidents || 0}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
