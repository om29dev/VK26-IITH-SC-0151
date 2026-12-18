import React, { useMemo, useState } from 'react';
import { Zap } from 'lucide-react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine } from 'recharts';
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

interface VoltageTrendCardProps {
  poleId: PoleId;
  livePackets: TelemetryPacket[];
}

export const VoltageTrendCard: React.FC<VoltageTrendCardProps> = ({ poleId, livePackets }) => {
  const [range, setRange] = useState<Range>('1h');
  const spanMin = RANGE_MIN[range];
  const { packets, loadedAt } = useTelemetrySeries(poleId, spanMin);

  const data = useMemo(() => {
    const now = Math.max(loadedAt / 1000, ...livePackets.map((p) => p.timestamp));
    const newestStored = packets.length ? packets[packets.length - 1].timestamp : 0;
    return [...packets, ...livePackets.filter((p) => p.pole_id === poleId && p.timestamp > newestStored)]
      .filter((p) => p.timestamp >= now - spanMin * 60 && typeof p.voltage === 'number')
      .map((p) => ({
        t: (p.timestamp - now) / 60,
        voltage: Number((p.voltage as number).toFixed(2))
      }));
  }, [packets, loadedAt, livePackets, poleId, spanMin]);

  const latest = data.length ? data[data.length - 1] : null;

  return (
    <Card
      title="AC Leakage Voltage"
      icon={<Zap size={20} />}
      action={
        <SegmentedControl<Range>
          ariaLabel="Voltage range"
          value={range}
          onChange={setRange}
          options={[{ value: '1h', label: '1h' }, { value: '6h', label: '6h' }, { value: '24h', label: '24h' }]}
        />
      }
    >
      <div style={{ fontSize: '12px', color: colors.textMuted, marginTop: '-8px', marginBottom: '6px' }}>
        {nodeLabel(poleId)}: probe voltage (5.0 V critical limit)
        {latest && (
          <strong style={{ marginLeft: '8px', color: latest.voltage > 5 ? colors.critical : colors.ink }}>
            Latest {latest.voltage.toFixed(2)} V
          </strong>
        )}
      </div>
      {data.length === 0 ? (
        <EmptyState icon={<Zap size={20} />} title="No voltage readings in this window" detail="The chart fills as telemetry arrives." minHeight={200} />
      ) : (
        <div style={{ flex: 1, minHeight: '210px' }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 12, right: 16, left: -12, bottom: 0 }}>
              <CartesianGrid stroke="#e2e8f0" vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                domain={[-spanMin, 0]}
                ticks={[-spanMin, -spanMin / 2, 0]}
                tickFormatter={fmtTick}
                tick={{ fontSize: 11.5, fill: colors.textMuted }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis tick={{ fontSize: 11.5, fill: colors.textMuted }} axisLine={false} tickLine={false} unit=" V" width={52} />
              <Tooltip
                formatter={(v) => [`${Number(v).toFixed(2)} V`, 'AC Voltage']}
                labelFormatter={(t) => fmtTick(Number(t))}
                contentStyle={{ borderRadius: '6px', border: `1px solid ${colors.border}`, fontSize: '12px' }}
              />
              <ReferenceLine y={5} stroke={colors.critical} strokeDasharray="4 4" />
              <Line dataKey="voltage" stroke={colors.warning} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  );
};
