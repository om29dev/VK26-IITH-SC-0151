import React from 'react';
import { StatTile } from '../ui/primitives';
import type { PoleId } from '../../types/telemetry';
import { nodeLabel } from '../../state/nodes';

interface ReportExecutiveSummaryProps {
  selectedPole: PoleId | 'all';
  timeWindow: '1h' | '6h' | '24h' | '7d';
  generatedAt: Date;
  totalSamples: number;
  criticalCount: number;
  warningCount: number;
}

export const ReportExecutiveSummary: React.FC<ReportExecutiveSummaryProps> = ({
  selectedPole,
  timeWindow,
  generatedAt,
  totalSamples,
  criticalCount,
  warningCount
}) => {
  return (
    <>
      {/* Document Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '2px solid #0f172a', paddingBottom: '16px' }}>
        <div>
          <div style={{ fontSize: '12px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.05em', color: '#2563eb' }}>
            NIRIKSHA Safety Report
          </div>
          <h1 style={{ fontSize: '24px', fontWeight: '800', color: '#0f172a', marginTop: '4px' }}>
            Mesh Fleet Telemetry & Safety Report
          </h1>
          <p style={{ fontSize: '13px', color: '#64748b', marginTop: '2px' }}>
            Scope: {selectedPole === 'all' ? 'All nodes' : nodeLabel(selectedPole)}, window: {timeWindow}
          </p>
        </div>
        <div style={{ textAlign: 'right', fontSize: '12px', color: '#64748b' }}>
          <div><strong>Generated:</strong> {generatedAt.toLocaleString()}</div>
          <div><strong>Total Samples:</strong> {totalSamples.toLocaleString()} frames</div>
        </div>
      </div>

      {/* Executive summary: every figure is limited to the chosen window and node */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px' }}>
        <StatTile label="Total data frames" value={totalSamples.toLocaleString()} tone="info" />
        <StatTile label="Critical alerts in window" value={criticalCount} hint="Voltage and tilt events" tone={criticalCount > 0 ? 'critical' : 'normal'} />
        <StatTile label="Warning alerts in window" value={warningCount} hint="Water, anomaly and telemetry notices" tone={warningCount > 0 ? 'warning' : 'normal'} />
      </div>
    </>
  );
};
