import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertsHistoryView } from '../components/views/AlertsHistoryView';
import { setLayout } from '../state/nodes';
import { makeAlert, makeLayout } from './helpers';
import type { LiveHazard } from '../hooks/liveHazards';

const hazards: LiveHazard[] = [
  { id: 'voltage', title: 'Voltage hazard (above 5 V)', severity: 'critical', description: 'Voltage detected.', poles: [1] },
  { id: 'down', title: 'Node tilted or fallen', severity: 'critical', description: 'Tilted.', poles: [2] },
  { id: 'ml_anomaly', title: 'Unusual sensor pattern', severity: 'warning', description: 'Odd.', poles: [2] },
  { id: 'offline', title: 'Node not reporting', severity: 'warning', description: 'Quiet.', poles: [3] }
];

const alerts = [
  makeAlert({ id: 1, pole_id: 1, severity: 'critical', title: 'Voltage in water', assigned_to: null, notes: null }),
  makeAlert({ id: 2, pole_id: 2, severity: 'warning', title: 'High water', assigned_to: 'Crew B', notes: 'On the way', status: 'ASSIGNED' }),
  makeAlert({ id: 3, pole_id: 3, severity: 'info', title: 'Old tilt', status: 'RESOLVED', resolved_by: 'Ana', assigned_to: 'Crew C' }),
  ...Array.from({ length: 12 }, (_, i) => makeAlert({ id: 10 + i, pole_id: 2, title: `Repeat ${i}`, trigger_value: null, triggered_at: null as never }))
];

const handlers = () => ({
  onToggleMute: vi.fn(),
  onSelectPole: vi.fn(),
  onAssignAlert: vi.fn(),
  onUpdateAlertStatus: vi.fn(),
  onResolveAlert: vi.fn(),
  onResolveSelected: vi.fn()
});

const view = (props: ReturnType<typeof handlers> & { databaseOk?: boolean | null } = handlers(), list = alerts) =>
  render(
    <AlertsHistoryView
      hazards={hazards}
      audioMuted={false}
      persistentAlerts={list}
      unresolvedAlerts={list.filter((a) => a.status !== 'RESOLVED')}
      {...props}
    />
  );

const click = (name: string | RegExp) => fireEvent.click(screen.getAllByRole('button', { name })[0]);

describe('alerts page', () => {
  beforeEach(() => setLayout(makeLayout()));

  it('lists live conditions and works an alert through its states', () => {
    const props = handlers();
    view(props);
    expect(screen.getByText('Voltage hazard (above 5 V)')).toBeTruthy();
    expect(screen.getByText('Live hazards: 4')).toBeTruthy(); // one per pole and kind
    expect(screen.getByText('Node not reporting')).toBeTruthy();
    click('Assign');
    const responder = screen.getByPlaceholderText('Responder');
    fireEvent.change(responder, { target: { value: '  ' } });
    fireEvent.keyDown(responder, { key: 'Enter' });
    expect(props.onAssignAlert).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    fireEvent.change(responder, { target: { value: 'Night crew' } });
    click('Save');
    expect(props.onAssignAlert).toHaveBeenCalledWith(1, 'Night crew');
    click('Track');
    expect(props.onUpdateAlertStatus).toHaveBeenCalledWith(1, 'IN_PROGRESS');
    click('Resolve');
    expect(props.onResolveAlert).toHaveBeenCalledWith(1);
    click(/^Node 1$/);
    expect(props.onSelectPole).toHaveBeenCalled();
  });

  it('selects alerts, pages through them and resolves the selection', () => {
    const props = handlers();
    view(props);
    fireEvent.click(screen.getByTitle('Select all open alerts on this page'));
    expect(screen.getByRole('button', { name: /Resolve selected \(10\)/ })).toBeTruthy();
    fireEvent.click(screen.getByTitle('Select all open alerts on this page'));
    expect(screen.queryByRole('button', { name: /Resolve selected/ })).toBeNull();
    const [, first, second] = screen.getAllByRole('checkbox');
    fireEvent.click(first);
    fireEvent.click(second);
    fireEvent.click(second);
    click(/Resolve selected \(1\)/);
    expect(props.onResolveSelected).toHaveBeenCalledWith([1]);
    click('Next');
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
    click('Previous');
    fireEvent.change(screen.getByDisplayValue('10 per page'), { target: { value: '50' } });
    expect(screen.getByText('Page 1 of 1')).toBeTruthy();
  });

  it('falls back to resolving one by one', () => {
    const props = { ...handlers(), onResolveSelected: undefined };
    view(props as never);
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    click(/Resolve selected/);
    expect(props.onResolveAlert).toHaveBeenCalledWith(1);
  });

  it('filters, searches and exports the history', () => {
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    view();
    fireEvent.click(screen.getByRole('tab', { name: /Full alert log/ }));
    expect(screen.getByText('Old tilt')).toBeTruthy();
    click(/^Filter$/);
    fireEvent.change(screen.getByDisplayValue('All Severities'), { target: { value: 'info' } });
    expect(screen.queryByText('High water')).toBeNull();
    fireEvent.change(screen.getByDisplayValue('All States'), { target: { value: 'RESOLVED' } });
    click(/All nodes/);
    fireEvent.click(screen.getAllByText('Relay, network 1', { selector: 'span' }).at(-1)!);
    click('Reset All');
    click('Apply Filters');
    click(/^Filter$/);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByText('Filter Alerts')).toBeNull();

    const search = screen.getByPlaceholderText(/Search alerts/);
    fireEvent.change(search, { target: { value: 'high water' } });
    click(/Export CSV \(1\)/);
    expect(clicked).toHaveBeenCalled();
    fireEvent.change(search, { target: { value: 'nothing like this' } });
    expect(screen.getByText('No alerts match the selected filters.')).toBeTruthy();
    fireEvent.click(search.parentElement!.querySelector('button')!);
    expect(screen.getByText('High water')).toBeTruthy();
  });

  it('says so when nothing is open', () => {
    view(handlers(), []);
    expect(screen.getByText(/No open logged alerts/)).toBeTruthy();
  });

  it('never claims all clear while the database is offline', () => {
    view({ ...handlers(), databaseOk: false }, []);
    expect(screen.getByText('Database offline: logged alerts unavailable')).toBeTruthy();
    expect(screen.getByText('The alert log cannot be read while the database is offline.')).toBeTruthy();
    expect(screen.queryByText(/No live hazards and no open logged alerts/)).toBeNull();
    expect(screen.getAllByText('Unavailable').length).toBe(3);
  });
});
