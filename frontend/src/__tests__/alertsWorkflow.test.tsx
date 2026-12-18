import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { AlertsTable } from '../components/alerts/AlertsTable';
import type { PersistentAlert } from '../types/telemetry';

afterEach(() => {
  cleanup();
});

const SAMPLE_ALERTS: PersistentAlert[] = [
  {
    id: 1,
    pole_id: 1,
    alert_type: 'voltage_surge',
    severity: 'critical',
    title: 'Electrocution Hazard',
    description: 'Voltage > 5V in flood zone',
    trigger_value: 9.2,
    unit: 'V',
    status: 'UNRESOLVED',
    triggered_at: '2026-12-11T10:00:00Z',
  },
  {
    id: 2,
    pole_id: 2,
    alert_type: 'tilt_collapse',
    severity: 'critical',
    title: 'Structural Tilt Hazard',
    description: 'Pole inclination > 15 deg',
    trigger_value: 18.4,
    unit: '°',
    status: 'ASSIGNED',
    assigned_to: 'Field Crew B',
    triggered_at: '2026-12-11T10:05:00Z',
  },
];

describe('AlertsTable Assign -> Track -> Resolve workflow', () => {
  it('supports assigning, tracking in-progress, and resolving alerts', () => {
    const onAssign = vi.fn();
    const onUpdateStatus = vi.fn();
    const onResolve = vi.fn();

    render(
      <AlertsTable
        paginatedAlerts={SAMPLE_ALERTS}
        isAllPageSelected={false}
        onToggleSelectAll={vi.fn()}
        unresolvedOnCurrentPageCount={2}
        selectedAlertIds={new Set()}
        onToggleSelect={vi.fn()}
        onSelectPole={vi.fn()}
        onAssignAlert={onAssign}
        onUpdateAlertStatus={onUpdateStatus}
        onResolveAlert={onResolve}
        activeTab="unresolved"
      />
    );

    expect(screen.getByText('Unresolved')).toBeTruthy();
    expect(screen.getByText('Assigned')).toBeTruthy();
    expect(screen.getByText('Assigned: Field Crew B')).toBeTruthy();

    const assignButtons = screen.getAllByText('Assign');
    fireEvent.click(assignButtons[0]);
    const input = screen.getByPlaceholderText('Responder') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Crew Alpha' } });
    fireEvent.click(screen.getByText('Save'));
    expect(onAssign).toHaveBeenCalledWith(1, 'Crew Alpha');

    const trackButtons = screen.getAllByText('Track');
    fireEvent.click(trackButtons[1]);
    expect(onUpdateStatus).toHaveBeenCalledWith(2, 'IN_PROGRESS');

    const resolveButtons = screen.getAllByText('Resolve');
    fireEvent.click(resolveButtons[0]);
    expect(onResolve).toHaveBeenCalledWith(1);
  });
});
