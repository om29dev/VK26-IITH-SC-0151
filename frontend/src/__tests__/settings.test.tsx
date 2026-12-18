import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from '../components/views/SettingsView';
import { setLayout } from '../state/nodes';
import { emitSettingsSync } from '../state/settingsSync';
import { makeLayout, stubFetch } from './helpers';

const routes = (stream = 'serial') => ({
  '/api/telemetry/db-config': { host: 'db.local', port: 5432, database: 'iot', user: 'svc', password: '' },
  '/api/mqtt': { connected: false, host: 'broker.local', port: 1883, topic: 'sensors/#', status: 'DISCONNECTED' },
  '/api/stream': { stream, active: stream },
  '/api/forecast/thresholds': { pole_thresholds_cm: { '2': 10 } },
  '/api/telemetry/status': { connected: true },
  '/api/': { status: 'success' }
});

const posts = (mock: ReturnType<typeof stubFetch>, fragment: string) =>
  mock.mock.calls.filter(([url, init]) => String(url).includes(fragment) && init?.method && init.method !== 'GET');

const view = (props: Partial<Parameters<typeof SettingsView>[0]> = {}) =>
  render(
    <SettingsView
      selectedPort=""
      ports={[{ device: 'COM7', description: 'USB serial', hwid: 'USB' }]}
      onConfigUpdate={vi.fn()}
      onScanPorts={vi.fn()}
      onResetData={vi.fn()}
      onOpenSiteSetup={vi.fn()}
      {...props}
    />
  );

describe('Settings', () => {
  beforeEach(() => setLayout(makeLayout()));

  it('switches the telemetry stream and configures serial', async () => {
    let mode = 'mqtt';
    const fetchMock = stubFetch({ ...routes(), '/api/stream': () => ({ stream: mode }) });
    const onConfigUpdate = vi.fn();
    const onScanPorts = vi.fn();
    view({ onConfigUpdate, onScanPorts });
    await screen.findByDisplayValue('broker.local');
    mode = 'serial';
    fireEvent.click(screen.getByRole('button', { name: /Gateway Serial/ }));
    await waitFor(() => expect(posts(fetchMock, '/api/stream')).toHaveLength(1));
    expect(onConfigUpdate).toHaveBeenCalledWith('COM7', 115200);
    fireEvent.click(await screen.findByRole('button', { name: /Rescan Ports/ }));
    expect(onScanPorts).toHaveBeenCalled();
    for (const select of screen.getAllByRole('combobox')) {
      const options = select.querySelectorAll('option');
      fireEvent.change(select, { target: { value: options[options.length - 1].value } });
    }
    expect(onConfigUpdate.mock.calls.length).toBeGreaterThan(1);
  });

  it('connects to an MQTT broker', async () => {
    const fetchMock = stubFetch(routes('mqtt'));
    view();
    const broker = await screen.findByDisplayValue('broker.local');
    fireEvent.change(broker, { target: { value: '10.0.0.5' } });
    fireEvent.change(screen.getByDisplayValue('1883'), { target: { value: '1884' } });
    fireEvent.change(screen.getByDisplayValue('sensors/#'), { target: { value: 'site/#' } });
    screen.getAllByPlaceholderText('optional').forEach((input) => fireEvent.change(input, { target: { value: 'x' } }));
    fireEvent.click(screen.getByRole('button', { name: /Connect to MQTT Broker/ }));
    await waitFor(() => expect(posts(fetchMock, '/api/mqtt/config')).toHaveLength(1));
    expect(JSON.parse(String(posts(fetchMock, '/api/mqtt/config')[0][1]!.body))).toMatchObject({ host: '10.0.0.5', port: 1884, topic: 'site/#' });
  });

  it('saves warning limits and the database and purges data', async () => {
    const fetchMock = stubFetch(routes());
    const onResetData = vi.fn();
    vi.stubGlobal('confirm', vi.fn(() => true));
    view({ onResetData });
    const limit = await screen.findByDisplayValue('10');
    fireEvent.change(limit, { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('All nodes warning limit (cm)'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save warning limits' }));
    expect(await screen.findByText('Warning limits saved.')).toBeTruthy();
    expect(JSON.parse(String(posts(fetchMock, '/api/forecast/thresholds')[0][1]!.body))).toEqual({ pole_id: null, warning_threshold_cm: 20 });

    fireEvent.change(await screen.findByDisplayValue('db.local'), { target: { value: 'db2' } });
    fireEvent.change(screen.getByDisplayValue('5432'), { target: { value: '5433' } });
    fireEvent.change(screen.getByDisplayValue('iot'), { target: { value: 'iot2' } });
    fireEvent.change(screen.getByDisplayValue('svc'), { target: { value: 'svc2' } });
    fireEvent.change(screen.getByPlaceholderText('Leave blank to keep the current one'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & Reconnect DB/ }));
    expect(await screen.findByText(/applied & verified/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Purge Data/ }));
    await waitFor(() => expect(onResetData).toHaveBeenCalled());
    expect(posts(fetchMock, '/api/telemetry/db-config')).toHaveLength(1);
  });

  it('reports failures', async () => {
    const refuse = () => new Response(JSON.stringify({ detail: 'Refused by server' }), { status: 400 });
    stubFetch({ '/api/': refuse });
    view({ ports: [] });
    expect(screen.getByText(/No COM Ports Detected/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /MQTT/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not switch');
    fireEvent.change(screen.getByPlaceholderText('e.g. mydb.123456.ap-south-1.rds.amazonaws.com'), { target: { value: 'db' } });
    const form = screen.getByRole('button', { name: /Save & Reconnect DB/ }).closest('form')!;
    fireEvent.submit(form);
    expect((await screen.findAllByText('Refused by server')).length).toBeGreaterThan(0);
  });

  it('sends the chosen baud rate to the open port', async () => {
    stubFetch({ ...routes(), '/api/ports': { baudrate: 57600, ports: [] } });
    const onConfigUpdate = vi.fn();
    view({ selectedPort: 'COM7', onConfigUpdate });
    const baud = await screen.findByLabelText('Baud rate');
    await waitFor(() => expect((baud as HTMLSelectElement).value).toBe('57600'));
    fireEvent.change(baud, { target: { value: '9600' } });
    expect(onConfigUpdate).toHaveBeenLastCalledWith('COM7', 9600);
    fireEvent.change(screen.getByLabelText('Serial port'), { target: { value: 'COM7' } });
    expect(onConfigUpdate).toHaveBeenLastCalledWith('COM7', 9600);
  });

  it('leaves the database password out unless one was typed', async () => {
    const fetchMock = stubFetch(routes());
    view();
    fireEvent.change(await screen.findByDisplayValue('db.local'), { target: { value: 'db2' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & Reconnect DB/ }));
    await screen.findByText(/applied & verified/);
    const body = JSON.parse(String(posts(fetchMock, '/api/telemetry/db-config')[0][1]!.body));
    expect(body).toEqual({ host: 'db2', port: 5432, user: 'svc', database: 'iot' });
    expect('password' in body).toBe(false);
  });

  it('rejects a bad warning limit in the form and keeps what was typed', async () => {
    const fetchMock = stubFetch(routes());
    view();
    const limit = await screen.findByDisplayValue('10');
    fireEvent.change(limit, { target: { value: '-3' } });
    expect(screen.getByDisplayValue('-3')).toBeTruthy();
    expect(limit.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('button', { name: 'Save warning limits' })).toHaveProperty('disabled', true);
    fireEvent.change(limit, { target: { value: 'abc' } });
    expect(screen.getByDisplayValue('abc')).toBeTruthy();
    expect(posts(fetchMock, '/api/forecast/thresholds')).toHaveLength(0);
  });

  it('shows the server reason when a warning limit is refused', async () => {
    stubFetch({ ...routes(), '/api/forecast/thresholds': (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Response(JSON.stringify({ detail: 'Threshold must be below the sensor range' }), { status: 422 })
        : { pole_thresholds_cm: { '2': 10 } } });
    view();
    await screen.findByDisplayValue('10');
    fireEvent.click(screen.getByRole('button', { name: 'Save warning limits' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Threshold must be below the sensor range');
    expect(screen.queryByText('Warning limits saved.')).toBeNull();
  });

  it('updates configured settings when another user broadcasts a change', async () => {
    stubFetch(routes('mqtt'));
    view();
    await screen.findByDisplayValue('broker.local');

    emitSettingsSync({ type: 'MQTT_CHANGED', host: 'broker.shared', port: 1885, topic: 'shared/#' });
    emitSettingsSync({ type: 'THRESHOLDS_CHANGED', default_threshold_cm: 24, pole_thresholds_cm: { '2': 16 } });

    expect(await screen.findByDisplayValue('broker.shared')).toBeTruthy();
    expect(screen.getByDisplayValue('1885')).toBeTruthy();
    expect(screen.getByDisplayValue('shared/#')).toBeTruthy();
    expect(screen.getByDisplayValue('24')).toBeTruthy();
    expect(screen.getByDisplayValue('16')).toBeTruthy();
  });
});
