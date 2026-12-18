import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReportsView } from '../components/views/ReportsView';
import { alertsInWindow } from '../utils/reporting';
import { HistoryView } from '../components/views/HistoryView';
import { HistoryPagination } from '../components/history/HistoryPagination';
import { setLayout } from '../state/nodes';
import { makeAlert, makeLayout, stubFetch } from './helpers';

const row = (seq: number, uid: number, sensors: Record<string, number | boolean>, anomaly: number | null = 0.2) => ({
  schema_version: 1,
  type: 'telemetry',
  node: { id: uid, uid, name: `Node ${uid}`, network: 1, role: 'relay', hardware_id: null },
  sequence: seq,
  recorded_at: new Date(1797176461000 + seq * 1000).toISOString(),
  source: 'serial',
  status: seq === 1 ? 'ALERT' : 'NORMAL',
  sensors: Object.fromEntries(Object.entries(sensors).map(([k, value]) => [k, { value, unit: '', status: 'CONNECTED' }])),
  analysis: { anomaly_score: anomaly, is_anomaly: seq === 2 }
});

const rows = [
  row(1, 1, { voltage: 12, tilted: true, tilt_angle: 30 }),
  row(2, 2, { water_depth: 4.5, tilted: false, power: 3 }),
  row(3, 3, {}, null)
];

const click = (name: string | RegExp) => fireEvent.click(screen.getAllByRole('button', { name })[0]);
const sequences = () => Array.from(document.querySelectorAll('tbody tr td:first-child div:first-child')).map((el) => el.textContent);

describe('telemetry history', () => {
  let fetchMock: ReturnType<typeof stubFetch>;
  beforeEach(() => {
    setLayout(makeLayout());
    fetchMock = stubFetch({ '/api/telemetry/history': { data: rows, total: 45 } });
  });

  const lastUrl = () => String(fetchMock.mock.calls.at(-1)![0]);

  it('asks the server to sort and search, and shows the raw packet', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    render(<HistoryView />);
    await screen.findAllByRole('button', { name: 'View JSON' });
    expect(lastUrl()).toContain('sort_by=seq&sort_dir=desc');
    // The page shows rows in the order the server sent them
    expect(sequences()).toEqual(['#1', '#2', '#3']);
    fireEvent.click(screen.getByText('Seq / Timestamp'));
    await waitFor(() => expect(lastUrl()).toContain('sort_by=seq&sort_dir=asc'));
    fireEvent.click(screen.getByRole('button', { name: 'AC Voltage' }));
    await waitFor(() => expect(lastUrl()).toContain('sort_by=voltage&sort_dir=asc'));
    fireEvent.click(screen.getByRole('button', { name: 'AC Voltage' }));
    await waitFor(() => expect(lastUrl()).toContain('sort_by=voltage&sort_dir=desc'));
    expect(screen.getByRole('columnheader', { name: 'AC Voltage' }).getAttribute('aria-sort')).toBe('descending');
    fireEvent.click(screen.getByRole('button', { name: 'Node' }));
    await waitFor(() => expect(lastUrl()).toContain('sort_by=node&sort_dir=asc'));

    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'fallen' } });
    await waitFor(() => expect(lastUrl()).toContain('q=fallen'));
    expect(lastUrl()).toContain('offset=0');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    await waitFor(() => expect(lastUrl()).not.toContain('q='));

    click('Export CSV');
    const exportUrl = String(open.mock.calls[0][0]);
    expect(exportUrl).toContain('/api/telemetry/export');
    expect(exportUrl).not.toContain('limit=');

    click('View JSON');
    expect(screen.getByText(/"schema_version": 1/)).toBeTruthy();
    fireEvent.click(document.querySelector('pre')!);
    fireEvent.click(screen.getByText(/^Packet /).closest('div')!.parentElement!.querySelector('button')!);
    expect(screen.queryByText(/"schema_version": 1/)).toBeNull();
  });

  it('filters by date on the server and refuses a backwards range', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    render(<HistoryView />);
    await screen.findAllByRole('button', { name: 'View JSON' });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01T08:00' } });
    await waitFor(() => expect(lastUrl()).toContain(`start=${encodeURIComponent(new Date('2026-12-01T08:00').toISOString())}`));
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-02T08:00' } });
    await waitFor(() => expect(lastUrl()).toContain('end='));
    click('Export CSV');
    expect(String(open.mock.calls[0][0])).toContain('start=');

    const calls = fetchMock.mock.calls.length;
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-01T08:00' } });
    expect((await screen.findByRole('alert')).textContent).toContain('start must be before the end');
    expect(screen.getByRole('button', { name: 'Export CSV' })).toHaveProperty('disabled', true);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('asks the server for filtered pages', async () => {
    render(<HistoryView />);
    await screen.findAllByRole('button', { name: 'View JSON' });
    click(/^Filter$/);
    fireEvent.change(screen.getByDisplayValue('Any'), { target: { value: 'tilted' } });
    await waitFor(() => expect(lastUrl()).toContain('is_upright=false'));
    fireEvent.change(screen.getByDisplayValue('Tilted only'), { target: { value: 'upright' } });
    await waitFor(() => expect(lastUrl()).toContain('is_upright=true'));
    click(/All nodes/);
    fireEvent.click(screen.getAllByText('Relay, network 1', { selector: 'span' })[0]);
    await waitFor(() => expect(lastUrl()).toContain('pole_id='));
    click('Reset all');
    click('Done');
    await waitFor(() => expect(lastUrl()).not.toContain('pole_id='));
    fireEvent.click(screen.getAllByTitle('Next Page')[0]);
    await waitFor(() => expect(lastUrl()).toContain('offset=20'));
    fireEvent.change(screen.getAllByDisplayValue('20')[0], { target: { value: '50' } });
    await waitFor(() => expect(lastUrl()).toContain('limit=50&offset=0'));
    click(/Refresh/);
    click(/^Filter$/);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Filter telemetry' })).toBeNull();
  });

  it('says why the table is empty when the backend fails', async () => {
    stubFetch({ '/api/telemetry/history': () => new Response(JSON.stringify({ detail: 'Database offline' }), { status: 503 }) });
    render(<HistoryView />);
    expect((await screen.findByRole('alert')).textContent).toContain('Database offline');
    expect(await screen.findByText('No telemetry records available.')).toBeTruthy();
  });

  it('jumps between many pages', () => {
    const onPageChange = vi.fn();
    render(<HistoryPagination currentPage={10} totalPages={20} totalCount={400} pageSize={20} onPageChange={onPageChange} />);
    expect(screen.getAllByText('...')).toHaveLength(2);
    for (const title of ['First Page', 'Previous Page', 'Next Page', 'Last Page']) fireEvent.click(screen.getByTitle(title));
    click('11');
    const jump = screen.getByPlaceholderText('Go');
    fireEvent.change(jump, { target: { value: '99' } });
    click('Go');
    fireEvent.change(jump, { target: { value: '15' } });
    click('Go');
    expect(onPageChange.mock.calls.map((c) => c[0])).toEqual([1, 9, 11, 20, 11, 15]);
  });
});

describe('reports', () => {
  const recent = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60000).toISOString();

  it('scopes alert counts to the window and node, exports and prints', async () => {
    setLayout(makeLayout());
    const summary = { min: 1, max: 2, avg: 1.5 };
    const fetchMock = stubFetch({
      '/api/telemetry/stats': { sample_count: 7, poles: { '2': { sample_count: 7, voltage: summary, power: summary, water_depth: summary } } },
      '/api/alerts': {
        alerts: [
          makeAlert({ id: 1, pole_id: 2, triggered_at: recent(10) }),
          makeAlert({ id: 2, pole_id: 3, severity: 'warning', status: 'RESOLVED', triggered_at: recent(30) }),
          // Outside even the widest window: a server that ignored the filter must not change the counts
          makeAlert({ id: 3, pole_id: 2, triggered_at: recent(60 * 24 * 30) })
        ]
      }
    });
    const open = vi.fn();
    const print = vi.fn();
    vi.stubGlobal('open', open);
    vi.stubGlobal('print', print);
    render(<ReportsView />);
    const tile = (label: string) => screen.getByText(label).parentElement!.querySelector('.nk-stat__value')!.textContent;
    await waitFor(() => expect(tile('Critical alerts in window')).toBe('1'));
    expect(tile('Warning alerts in window')).toBe('1');
    const alertUrl = () => String(fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/alerts')).at(-1)![0]);
    expect(alertUrl()).toMatch(/start=.*&end=/);

    for (const window of ['1h', '6h', '7d']) {
      if (!screen.queryByText('Report Scope')) click(/Filter Report Scope/);
      fireEvent.change(screen.getByDisplayValue(/Past/), { target: { value: window } });
      await act(async () => {});
      click('Export CSV');
    }
    expect(open).toHaveBeenCalledTimes(3);
    expect(String(open.mock.calls[0][0])).not.toContain('limit=');
    expect(String(open.mock.calls[0][0])).toContain('start=');
    click(/All nodes/);
    fireEvent.click(screen.getAllByText('Relay, network 1', { selector: 'span' })[0]);
    await waitFor(() => expect(alertUrl()).toContain('node='));
    await waitFor(() => expect(tile('Warning alerts in window')).toBe('0'));
    click('Export CSV');
    expect(String(open.mock.calls.at(-1)![0])).toContain('pole_id=');
    click('Reset');
    click('Apply Scope');
    click(/Filter Report Scope/);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByText('Report Scope')).toBeNull();
    click(/Refresh/);
    click('Print');
    click('Download PDF Report');
    expect(print).toHaveBeenCalledTimes(2);
  });

  it('takes exact counts from the alert summary when the server has one', async () => {
    setLayout(makeLayout());
    const fetchMock = stubFetch({
      '/api/telemetry/stats': { sample_count: 0, poles: {} },
      '/api/alerts/summary': { total: 5000, by_severity: { critical: 4000, warning: 1000 }, by_status: { RESOLVED: 10 }, database_connected: true },
      '/api/alerts': { alerts: [makeAlert({ triggered_at: recent(1) })] }
    });
    render(<ReportsView />);
    const tile = (label: string) => screen.getByText(label).parentElement!.querySelector('.nk-stat__value')!.textContent;
    await waitFor(() => expect(tile('Critical alerts in window')).toBe('4000'));
    expect(tile('Warning alerts in window')).toBe('1000');
    const summaryUrl = String(fetchMock.mock.calls.find(([u]) => String(u).includes('/api/alerts/summary'))![0]);
    expect(summaryUrl).toMatch(/start=.*&end=/);
  });

  it('treats a summary from a disconnected database as offline', async () => {
    stubFetch({
      '/api/telemetry/stats': { sample_count: 0, poles: {} },
      '/api/alerts/summary': { total: 0, by_severity: {}, by_status: {}, database_connected: false },
      '/api/alerts': { alerts: [] }
    });
    render(<ReportsView />);
    expect((await screen.findByRole('alert')).textContent).toContain('database is offline');
  });

  it('says so when the report cannot be built', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    render(<ReportsView />);
    expect((await screen.findByRole('alert')).textContent).toContain('down');
  });

  it('does not pass off an offline database as a quiet site', async () => {
    stubFetch({});
    render(<ReportsView databaseOk={false} />);
    expect(screen.getByRole('alert').textContent).toContain('database is offline');
  });

  it('keeps only alerts inside the window and node', () => {
    const list = [makeAlert({ id: 1, pole_id: 2, triggered_at: '2026-12-01T10:00:00Z' }), makeAlert({ id: 2, pole_id: 3, triggered_at: '2026-12-01T10:00:00Z' })];
    const start = Date.parse('2026-12-01T09:00:00Z');
    const end = Date.parse('2026-12-01T11:00:00Z');
    expect(alertsInWindow(list, start, end, 'all')).toHaveLength(2);
    expect(alertsInWindow(list, start, end, 3).map((a) => a.id)).toEqual([3 - 1]);
    expect(alertsInWindow(list, end, end + 1, 'all')).toHaveLength(0);
  });
});
