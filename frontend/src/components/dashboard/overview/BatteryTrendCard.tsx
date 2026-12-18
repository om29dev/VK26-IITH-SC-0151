import React, { useMemo, useState } from 'react';
import { BatteryCharging } from 'lucide-react';
import { ResponsiveContainer, ComposedChart, Line, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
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

interface BatteryTrendCardProps {
  poleId: PoleId;
  livePackets: TelemetryPacket[];
}

export const BatteryTrendCard: React.FC<BatteryTrendCardProps> = ({ poleId, livePackets }) => {
  const [range, setRange] = useState<Range>('1h');
  const spanMin = RANGE_MIN[range];
  const { packets, loadedAt } = useTelemetrySeries(poleId, spanMin);

  const data = useMemo(() => {
    const now = Math.max(loadedAt / 1000, ...livePackets.map((p) => p.timestamp));
    const newestStored = packets.length ? packets[packets.length - 1].timestamp : 0;
    return [...packets, ...livePackets.filter((p) => p.pole_id === poleId && p.timestamp > newestStored)]
      .filter((p) => p.timestamp >= now - spanMin * 60 && (typeof p.battery_pct === 'number' || typeof p.battery_v === 'number'))
      .map((p) => ({
        t: (p.timestamp - now) / 60,
        pct: typeof p.battery_pct === 'number' ? Number(p.battery_pct.toFixed(1)) : null,
        volts: typeof p.battery_v === 'number' ? Number(p.battery_v.toFixed(2)) : null
      }));
  }, [packets, loadedAt, livePackets, poleId, spanMin]);

  const latest = data.length ? data[data.length - 1] : null;

  return (
    <Card
      title="Battery Trend"
      icon={<BatteryCharging size={20} />}
      action={
        <SegmentedControl<Range>
          ariaLabel="Battery range"
          value={range}
          onChange={setRange}
          options={[{ value: '1h', label: '1h' }, { value: '6h', label: '6h' }, { value: '24h', label: '24h' }]}
        />
      }
    >
      <div style={{ fontSize: '12px', color: colors.textMuted, marginTop: '-8px', marginBottom: '6px' }}>
        {nodeLabel(poleId)}: charge % and LiPo voltage
        {latest && (
          <strong style={{ marginLeft: '8px', color: latest.pct !== null && latest.pct < 20 ? colors.critical : colors.ink }}>
            {latest.pct !== null ? `${Math.round(latest.pct)}%` : '0%'}
            {latest.volts !== null ? ` (${latest.volts.toFixed(2)} V)` : ''}
          </strong>
        )}
      </div>
      {data.length === 0 ? (
        <EmptyState icon={<BatteryCharging size={20} />} title="No battery readings in this window" detail="The chart fills as telemetry arrives." minHeight={200} />
      ) : (
        <div style={{ flex: 1, minHeight: '210px' }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 12, right: 8, left: -12, bottom: 0 }}>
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
              <YAxis
                yAxisId="pct"
                domain={[0, 100]}
                tick={{ fontSize: 11.5, fill: colors.textMuted }}
                axisLine={false}
                tickLine={false}
                unit="%"
                width={46}
              />
              <YAxis
                yAxisId="volts"
                orientation="right"
                domain={[3.0, 4.3]}
                tick={{ fontSize: 11.5, fill: colors.textMuted }}
                axisLine={false}
                tickLine={false}
                unit="V"
                width={44}
              />
              <Tooltip
                formatter={(v, name) => [name === 'pct' ? `${Number(v).toFixed(0)}%` : `${Number(v).toFixed(2)} V`, name === 'pct' ? 'Battery %' : 'Battery V']}
                labelFormatter={(t) => fmtTick(Number(t))}
                contentStyle={{ borderRadius: '6px', border: `1px solid ${colors.border}`, fontSize: '12px' }}
              />
              <Line yAxisId="pct" dataKey="pct" stroke={colors.normal} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
              <Line yAxisId="volts" dataKey="volts" stroke={colors.blue} strokeWidth={1.75} strokeDasharray="4 3" dot={false} isAnimationActive={false} connectNulls />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  );
};
