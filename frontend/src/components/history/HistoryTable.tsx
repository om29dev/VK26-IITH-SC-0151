import React from 'react';
import { AlertTriangle, CheckCircle2, ArrowUpDown, ArrowUp, ArrowDown } from 'lucide-react';
import type { TelemetryPacket } from '../../types/telemetry';
import { nodeLabel } from '../../state/nodes';
import { isTilted } from '../../utils/tilt';
import { TILT_ALARM_DEG, VOLTAGE_ALARM_V } from '../../constants/hazards';

/** Sort keys exactly as the history endpoint accepts them. */
export type SortColumn =
  | 'seq'
  | 'node'
  | 'voltage'
  | 'water_depth'
  | 'distance'
  | 'rise_rate'
  | 'us_quality'
  | 'battery_pct'
  | 'spikes_rejected'
  | 'anomaly_score';

export type SortDirection = 'asc' | 'desc';

export interface HistoryTableProps {
  records: TelemetryPacket[];
  isLoading: boolean;
  searchQuery: string;
  sortColumn: SortColumn;
  sortDirection: SortDirection;
  onSort: (col: SortColumn) => void;
  onInspect: (packet: TelemetryPacket) => void;
}

export const HistoryTable: React.FC<HistoryTableProps> = ({
  records,
  isLoading,
  searchQuery,
  sortColumn,
  sortDirection,
  onSort,
  onInspect
}) => {
  const formatTimestamp = (ts: number | string) => {
    if (!ts) return 'No data';
    const d = typeof ts === 'number' ? new Date(ts > 1e11 ? ts : ts * 1000) : new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  const reading = (packet: TelemetryPacket, key: keyof TelemetryPacket): number | null => {
    if (packet.sensors?.[key as string]?.status === 'NOT_CONNECTED') return null;
    const value = packet[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const formatReading = (value: number | null, unit: string, digits = 1) =>
    value === null ? 'Not Connected' : `${value.toFixed(digits)}${unit}`;
  const formatGroup = (packet: TelemetryPacket, values: Array<[string, keyof TelemetryPacket, string, number?]>) =>
    values.map(([label, key, unit, digits = 1]) => `${label} ${formatReading(reading(packet, key), unit, digits)}`).join('\n');

  const renderSortHeader = (label: string, column: SortColumn, align: 'left' | 'right' = 'left') => {
    const isSorted = sortColumn === column;
    const Icon = !isSorted ? ArrowUpDown : sortDirection === 'asc' ? ArrowUp : ArrowDown;
    return (
      <th aria-sort={isSorted ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'} style={{ padding: '12px 16px', textAlign: align }}>
        <button type="button" className={isSorted ? 'nk-sort-btn nk-sort-btn--active' : 'nk-sort-btn'} onClick={() => onSort(column)}>
          <span>{label}</span>
          <Icon size={13} aria-hidden="true" />
        </button>
      </th>
    );
  };

  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', minWidth: '1650px', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
        <thead>
          <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #f1f5f9' }}>
            {renderSortHeader('Seq / Timestamp', 'seq')}
            {renderSortHeader('Node', 'node')}
            <th style={{ padding: '12px 16px', color: '#475569', fontWeight: 600 }}>Pole Structure</th>
            {renderSortHeader('AC Voltage', 'voltage')}
            {renderSortHeader('Water Depth', 'water_depth')}
            {renderSortHeader('Distance', 'distance')}
            {renderSortHeader('Rise Rate', 'rise_rate')}
            {renderSortHeader('Echo Conf.', 'us_quality')}
            {renderSortHeader('Battery', 'battery_pct')}
            {renderSortHeader('Spikes', 'spikes_rejected')}
            <th style={{ padding: '12px 8px', color: '#475569', fontWeight: 600 }}>Environment / Gas</th>
            <th style={{ padding: '12px 8px', color: '#475569', fontWeight: 600 }}>Electrical</th>
            <th style={{ padding: '12px 8px', color: '#475569', fontWeight: 600 }}>Tilt / Fire</th>
            {renderSortHeader('ML Anomaly', 'anomaly_score')}
            <th style={{ padding: '12px 16px', textAlign: 'right', color: '#475569', fontWeight: '600' }}>
              Payload
            </th>
          </tr>
        </thead>
        <tbody>
          {isLoading ? (
            <tr>
              <td colSpan={15} style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
                Loading telemetry records
              </td>
            </tr>
          ) : records.length === 0 ? (
            <tr>
              <td colSpan={15} style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
                {searchQuery ? `No telemetry records matched "${searchQuery}".` : 'No telemetry records available.'}
              </td>
            </tr>
          ) : (
            records.map((r, idx) => {
              const voltage = reading(r, 'voltage');
              const isSurge = voltage !== null && voltage > VOLTAGE_ALARM_V;
              const angle = reading(r, 'tilt_angle');
              const isTilt = isTilted(r) || (angle !== null && angle >= TILT_ALARM_DEG);
              const batteryPct = reading(r, 'battery_pct');
              const batteryVoltage = reading(r, 'battery_v');
              const batteryValues = [
                batteryPct === null ? null : `${Math.round(batteryPct)}%`,
                batteryVoltage === null ? null : `${batteryVoltage.toFixed(2)} V`
              ].filter((value): value is string => value !== null);

              return (
                <tr
                  key={`${r.seq}-${r.timestamp}-${idx}`}
                  style={{
                    borderBottom: '1px solid #f1f5f9',
                    backgroundColor: isTilt || isSurge ? '#fef2f2' : 'transparent',
                    transition: 'background-color 0.15s ease'
                  }}
                >
                  <td style={{ padding: '12px 16px' }}>
                    <div style={{ fontWeight: '700', color: '#0f172a' }}>#{r.seq}</div>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>{formatTimestamp(r.timestamp)}</div>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{ fontSize: '11px', fontWeight: '700', padding: '3px 8px', borderRadius: '4px', backgroundColor: '#eff6ff', color: '#2563eb' }}>
                      {nodeLabel(r.pole_id)}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    {r.is_upright === false ? (
                      <span className="nk-hazard-text" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <AlertTriangle size={13} />
                        Tilted
                      </span>
                    ) : r.is_upright === true ? (
                      <span style={{ fontWeight: 600, color: '#059669', display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <CheckCircle2 size={13} />
                        Upright
                      </span>
                    ) : (
                      <span className="nk-muted">Not Connected</span>
                    )}
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{ fontWeight: '600', color: isSurge ? '#dc2626' : '#0f172a' }}>
                      {formatReading(voltage, ' V', 2)}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{ fontWeight: '600', color: '#0f172a' }}>
                      {formatReading(reading(r, 'water_depth'), ' cm')}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{ fontWeight: '600', color: '#0f172a' }}>
                      {formatReading(reading(r, 'distance'), ' cm')}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{ fontWeight: '600', color: '#0f172a' }}>
                      {formatReading(reading(r, 'rise_rate'), ' cm/min')}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{ fontWeight: '600', color: '#0f172a' }}>
                      {formatReading(reading(r, 'us_quality'), '%', 0)}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{ fontWeight: '600', color: batteryPct !== null && batteryPct < 20 ? '#dc2626' : '#0f172a' }}>
                      {batteryValues.length > 0 ? batteryValues.join(' / ') : 'Not Connected'}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{ fontWeight: '600', color: '#0f172a' }}>
                      {formatReading(reading(r, 'spikes_rejected'), '', 0)}
                    </span>
                  </td>
                  <td style={{ padding: '8px', whiteSpace: 'pre-line', fontSize: '11px' }}>
                    {formatGroup(r, [
                      ['T', 'temperature', '°C'],
                      ['RH', 'humidity', '%', 0],
                      ['MQ2', 'mq2', ' ppm'],
                      ['MQ7', 'mq7', ' ppm'],
                      ['MQ135', 'mq135', ' ppm'],
                      ['MQ136', 'mq136', ' ppm']
                    ])}
                  </td>
                  <td style={{ padding: '8px', whiteSpace: 'pre-line', fontSize: '11px' }}>
                    {formatGroup(r, [
                      ['A', 'current_a', ' A', 2],
                      ['W', 'power', ' W'],
                      ['kWh', 'energy', '', 2],
                      ['Hz', 'frequency', ''],
                      ['PF', 'pf', '', 2]
                    ])}
                  </td>
                  <td style={{ padding: '8px', whiteSpace: 'pre-line', fontSize: '11px' }}>
                    {formatGroup(r, [['Tilt', 'tilt_angle', '°'], ['Fire', 'fire_combustion_index', '%']])}
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    {r.anomaly_score !== null && r.anomaly_score !== undefined ? (
                      <span style={{ fontSize: '11px', fontWeight: r.is_ml_anomaly ? '700' : '500', color: r.is_ml_anomaly ? '#dc2626' : '#475569' }}>
                        {r.anomaly_score.toFixed(2)} {r.is_ml_anomaly ? '(anomaly)' : '(normal)'}
                      </span>
                    ) : (
                      <span style={{ color: '#64748b' }}>Not Connected</span>
                    )}
                  </td>
                  <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                    <button
                      onClick={() => onInspect(r)}
                      style={{
                        padding: '4px 8px',
                        borderRadius: '4px',
                        border: '1px solid #cbd5e1',
                        backgroundColor: '#ffffff',
                        color: '#334155',
                        fontSize: '11px',
                        fontWeight: '600',
                        cursor: 'pointer'
                      }}
                    >
                      View JSON
                    </button>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
};
