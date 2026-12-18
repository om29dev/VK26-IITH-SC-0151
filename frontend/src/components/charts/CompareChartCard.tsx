import React from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { Card, EmptyState } from '../ui/primitives';
import { colors } from '../../theme/tokens';

export interface ComparePoint {
  timeLabel: string;
  timestamp: number;
  valA: number | null;
  valB: number | null;
}

interface CompareChartCardProps {
  title: string;
  unit: string;
  nameA: string;
  nameB: string;
  data: ComparePoint[];
}

export const CompareChartCard: React.FC<CompareChartCardProps> = ({ title, unit, nameA, nameB, data }) => {
  const hasData = data.some((d) => d.valA !== null || d.valB !== null);
  return (
    <Card title={unit ? `${title} (${unit})` : title} padding="18px 18px 12px">
      {!hasData ? (
        <EmptyState title="No data in this time range" minHeight={240} />
      ) : (
        <div style={{ height: '260px' }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 4, right: 12, left: -14, bottom: 0 }}>
              <CartesianGrid stroke="#e2e8f0" vertical={false} />
              <XAxis dataKey="timeLabel" tick={{ fontSize: 11, fill: colors.textMuted }} tickLine={false} axisLine={{ stroke: '#e2e8f0' }} minTickGap={45} />
              <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11, fill: colors.textMuted }} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={{ borderRadius: '6px', border: `1px solid ${colors.border}`, fontSize: '12px' }} />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
              <Line name={nameA} dataKey="valA" stroke={colors.blue} strokeWidth={2.4} dot={false} isAnimationActive={false} />
              <Line name={nameB} dataKey="valB" stroke="#ea580c" strokeWidth={2.4} strokeDasharray="5 3" dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  );
};
