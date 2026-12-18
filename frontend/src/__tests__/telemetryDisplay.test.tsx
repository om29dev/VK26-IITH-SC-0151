import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NodeTelemetryGrid } from '../components/dashboard/overview/NodeTelemetryGrid';
import { HistoryTable } from '../components/history/HistoryTable';
import { ReportNodeStatsTable, type MetricStat, type PoleStatSummary } from '../components/reports/ReportNodeStatsTable';
import { makeLayout, makeNode, makePacket } from './helpers';
import { setLayout } from '../state/nodes';

describe('telemetry sensor display', () => {
  it('shows missing environmental and tilt readings as not connected instead of zero', () => {
    render(
      <NodeTelemetryGrid
        node={makeNode(2, { sensors: ['dht11', 'mq2', 'imu', 'pzem'] })}
        packet={makePacket({
          is_upright: null,
          temperature: null,
          humidity: null,
          mq2: null,
          tilt_angle: null
        })}
        state={{ isDown: false, isOffline: false, secondsSince: 1 }}
      />
    );

    for (const label of ['Temperature', 'Humidity', 'Combustible gas / smoke', 'Tilt angle', 'Pole Structure']) {
      const tile = screen.getByText(label).closest('.nk-metric-tile');
      if (!(tile instanceof HTMLElement)) throw new Error(`${label} tile was not rendered`);
      const value = tile.querySelector('.nk-metric-tile__val');
      if (!(value instanceof HTMLElement)) throw new Error(`${label} value was not rendered`);
      expect(value.textContent).toBe('Not Connected');
    }
  });

  it('includes environmental, gas, electrical and tilt measurements in reports', () => {
    setLayout(makeLayout());
    const stat = (min: number | null, avg: number | null, max: number | null): MetricStat => ({ min, avg, max });
    const nodeStats: PoleStatSummary = {
      sample_count: 3,
      tilt_incidents: 0,
      voltage: stat(0, 0, 0),
      water_depth: stat(2, 4, 6),
      temperature: stat(20, 23, 26),
      humidity: stat(50, 60, 70),
      mq2: stat(8, 10, 12),
      mq7: stat(1, 2, 3),
      mq135: stat(40, 45, 50),
      mq136: stat(1, 2, 3),
      current_a: stat(0.3, 0.4, 0.5),
      power: stat(10, 12, 14),
      energy: stat(2, 3, 4),
      frequency: stat(49, 50, 51),
      pf: stat(0.8, 0.9, 1),
      tilt_angle: stat(1, 2, 3),
      fire_combustion_index: stat(0, 10, 20)
    };

    render(<ReportNodeStatsTable statsData={{ 2: nodeStats }} selectedPole="all" />);

    const row = screen.getByText('Node 2').closest('tr');
    if (!(row instanceof HTMLTableRowElement)) throw new Error('Node 2 report row was not rendered');
    expect(row.textContent).toContain('20.0 / 23.0 / 26.0 °C');
    expect(row.textContent).toContain('MQ2: 10.0 ppm');
    expect(row.textContent).toContain('Current: 0.40 A');
    expect(row.textContent).toContain('Fire: 10.0%');
    expect(screen.getAllByText('Not Connected').length).toBeGreaterThan(0);
  });

  it('shows expanded history readings and preserves real zero values', () => {
    render(
      <HistoryTable
        records={[
          makePacket({
            temperature: 22,
            humidity: 55,
            mq2: 8,
            mq7: null,
            tilt_angle: 12,
            fire_combustion_index: 0,
            voltage: null,
            water_depth: null,
            is_upright: null
          })
        ]}
        isLoading={false}
        searchQuery=""
        sortColumn="seq"
        sortDirection="desc"
        onSort={vi.fn()}
        onInspect={vi.fn()}
      />
    );

    const row = screen.getByText('#1').closest('tr');
    if (!(row instanceof HTMLTableRowElement)) throw new Error('History row was not rendered');
    expect(row.textContent).toContain('Temp 22.0°C / RH 55%');
    expect(row.textContent).toContain('MQ2 8.0 ppm / MQ7 Not Connected');
    expect(row.textContent).toContain('12.0°');
    expect(row.textContent).toContain('0.0%');
    expect(row.textContent).toContain('Not Connected');
    expect(row.textContent).not.toContain('0.00 V');
  });
});
