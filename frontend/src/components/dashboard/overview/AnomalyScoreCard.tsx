import React, { useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import type { PoleId, TelemetryPacket } from '../../../types/telemetry';
import { Card, SegmentedControl, EmptyState } from '../../ui/primitives';
import { colors } from '../../../theme/tokens';
import { nodeLabel } from '../../../state/nodes';
import { useTelemetrySeries } from '../../../hooks/useTelemetrySeries';

type Range = '1h' | '6h' | '24h';
const RANGE_MIN: Record<Range, number> = { '1h': 60, '6h': 360, '24h': 1440 };

const fmtTick = (t: number) => {
  if (Math.abs(t) < 0.5) return 'Now';
  const abs = Math.abs(t);
  return abs >= 60 && abs % 60 === 0 ? `${abs / 60}h ago` : `${Math.round(abs)} min ago`;
};

interface AnomalyScoreCardProps {
  poleId: PoleId;
  livePackets: TelemetryPacket[];
}

/** Isolation Forest score of the selected node, 0 to 1. Readings the model flagged are marked red. */
export const AnomalyScoreCard: React.FC<AnomalyScoreCardProps> = ({ poleId, livePackets }) => {
  const [range, setRange] = useState<Range>('1h');
  const spanMin = RANGE_MIN[range];
  const { packets, loadedAt } = useTelemetrySeries(poleId, spanMin);

  const data = useMemo(() => {
    const now = Math.max(loadedAt / 1000, ...livePackets.map((p) => p.timestamp));
    const newestStored = packets.length ? packets[packets.length - 1].timestamp : 0;
    return [...packets, ...livePackets.filter((p) => p.pole_id === poleId && p.timestamp > newestStored)]
      .filter((p) => typeof p.anomaly_score === 'number' && p.timestamp >= now - spanMin * 60)
      .map((p) => ({ t: (p.timestamp - now) / 60, score: p.anomaly_score as number, flagged: p.is_ml_anomaly === true }));
  }, [packets, loadedAt, livePackets, poleId, spanMin]);

  const latest = data.length ? data[data.length - 1] : null;

  return (
    <Card
      title="Anomaly Score"
      icon={<Activity size={20} />}
      action={<SegmentedControl<Range> ariaLabel="Anomaly range" value={range} onChange={setRange} options={[{ value: '1h', label: '1h' }, { value: '6h', label: '6h' }, { value: '24h', label: '24h' }]} />}
    >
      <div style={{ fontSize: '12px', color: colors.textMuted, marginTop: '-8px', marginBottom: '6px' }}>
        {nodeLabel(poleId)}: 0 is usual, 1 is most unusual
        {latest && (
          <strong style={{ marginLeft: '8px', color: latest.flagged ? colors.critical : colors.ink }}>
            Latest {latest.score.toFixed(2)}{latest.flagged ? ', anomaly' : ''}
          </strong>
        )}
      </div>
      {data.length === 0 ? (
        <EmptyState icon={<Activity size={20} />} title="No anomaly scores in this window" detail="The chart fills as telemetry arrives." minHeight={200} />
      ) : (
        <div style={{ flex: 1, minHeight: '210px' }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 12, right: 16, left: -20, bottom: 0 }}>
              <CartesianGrid stroke="#e2e8f0" vertical={false} />
              <XAxis dataKey="t" type="number" domain={[-spanMin, 0]} ticks={[-spanMin, -spanMin / 2, 0]} tickFormatter={fmtTick} tick={{ fontSize: 11.5, fill: colors.textMuted }} axisLine={false} tickLine={false} />
              <YAxis domain={[0, 1]} tick={{ fontSize: 11.5, fill: colors.textMuted }} axisLine={false} tickLine={false} />
              <Tooltip
                formatter={(v) => [Number(v).toFixed(2), 'Score']}
                labelFormatter={(t) => fmtTick(Number(t))}
                contentStyle={{ borderRadius: '6px', border: `1px solid ${colors.border}`, fontSize: '12px' }}
              />
              <Line
                dataKey="score"
                stroke={colors.blue}
                strokeWidth={2}
                isAnimationActive={false}
                dot={({ cx, cy, index, payload }: { cx?: number; cy?: number; index?: number; payload?: { flagged: boolean } }) =>
                  payload?.flagged ? <circle key={index} cx={cx} cy={cy} r={3.5} fill={colors.critical} /> : <g key={index} />
                }
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  );
};
