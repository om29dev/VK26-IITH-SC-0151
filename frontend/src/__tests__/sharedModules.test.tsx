import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { API_BASE } from '../constants/api';
import { ApiError, apiFetch, apiJson, apiUrl, errorDetail } from '../api/client';
import { isoToLocalInput, localInputToIso, rangeProblem, telemetryExportUrl, telemetryFilterQuery } from '../api/telemetry';
import { collectLiveHazards, countLiveHazards } from '../hooks/liveHazards';
import { pathFor, viewForPath } from '../routes';
import { parseThreshold } from '../utils/reporting';
import { Badge, Button, Callout, StatTile } from '../components/ui/primitives';
import { HistoryPacketModal } from '../components/history/HistoryPacketModal';
import { makePacket, stubFetch } from './helpers';
import type { PoleState } from '../types/telemetry';

describe('the API client', () => {
  it('builds every backend address from the one configured base', () => {
    expect(apiUrl('/api/nodes')).toBe(`${API_BASE}/api/nodes`);
    expect(apiUrl('api/nodes')).toBe(`${API_BASE}/api/nodes`);
    expect(apiUrl('/api/x', { a: 1, b: undefined, c: null, d: '', e: false })).toBe(`${API_BASE}/api/x?a=1&e=false`);
    expect(apiUrl('/api/x?y=1', { z: 'a b' })).toBe(`${API_BASE}/api/x?y=1&z=a+b`);
    expect(apiUrl('/api/x', {})).toBe(`${API_BASE}/api/x`);
  });

  it('reads the reason FastAPI gives', () => {
    expect(errorDetail({ detail: 'Nope' }, 'f')).toBe('Nope');
    expect(errorDetail({ detail: [{ msg: 'too big' }, { msg: 'too small' }, 7] }, 'f')).toBe('too big; too small');
    expect(errorDetail({ message: 'Said so' }, 'f')).toBe('Said so');
    expect(errorDetail({ detail: [] }, 'f')).toBe('f');
    expect(errorDetail(null, 'f')).toBe('f');
  });

  it('sends JSON and throws the server reason on an HTTP error', async () => {
    const mock = stubFetch({
      '/ok': (_url: string, init?: RequestInit) => ({ echo: init?.body, type: (init?.headers as Record<string, string> | undefined)?.['Content-Type'] }),
      '/bad': () => new Response(JSON.stringify({ detail: 'Rejected' }), { status: 422 }),
      '/html': () => new Response('<html>', { status: 500 })
    });
    await expect(apiJson('/ok', { method: 'POST', json: { a: 1 } })).resolves.toEqual({ echo: '{"a":1}', type: 'application/json' });
    await expect(apiJson('/bad')).rejects.toEqual(new ApiError('Rejected', 422));
    await expect(apiJson('/html')).rejects.toThrow('Request failed (500)');
    await apiFetch('/ok', { query: { n: 2 } });
    expect(String(mock.mock.calls.at(-1)![0])).toBe(`${API_BASE}/ok?n=2`);
  });
});

describe('telemetry filters', () => {
  it('turns the form into server query values', () => {
    expect(telemetryFilterQuery({ poleId: 4, upright: 'tilted', q: '  fallen ', start: '2026-01-01T00:00:00.000Z', end: null })).toEqual({
      pole_id: 4,
      is_upright: false,
      q: 'fallen',
      start: '2026-01-01T00:00:00.000Z',
      end: undefined
    });
    expect(telemetryFilterQuery({})).toEqual({ pole_id: undefined, is_upright: undefined, q: undefined, start: undefined, end: undefined });
    expect(telemetryExportUrl({ poleId: 'all', upright: 'upright' })).toBe(`${API_BASE}/api/telemetry/export?is_upright=true`);
  });

  it('checks the date range', () => {
    expect(localInputToIso('')).toBeNull();
    expect(localInputToIso('not a date')).toBeNull();
    expect(localInputToIso(isoToLocalInput(new Date('2026-05-04T03:02:00Z')))).toBe('2026-05-04T03:02:00.000Z');
    expect(rangeProblem('', '')).toBeNull();
    expect(rangeProblem('junk', '')).toMatch(/start date/);
    expect(rangeProblem('', 'junk')).toMatch(/end date/);
    expect(rangeProblem('2026-02-01T00:00', '2026-01-01T00:00')).toMatch(/before the end/);
  });

  it('accepts blank or positive warning limits only', () => {
    expect(parseThreshold(' ')).toBeNull();
    expect(parseThreshold('12.5')).toBe(12.5);
    expect(parseThreshold('0')).toBe('invalid');
    expect(parseThreshold('abc')).toBe('invalid');
  });
});

describe('live hazards', () => {
  const ok: PoleState = { isDown: false, isOffline: false, secondsSince: 1 };

  it('counts each pole and kind once, from the latest readings', () => {
    const hazards = collectLiveHazards({
      uids: [1, 2, 3, 4, 5],
      latestByNode: {
        1: makePacket({ pole_id: 1, voltage: 9 }),
        2: makePacket({ pole_id: 2, water_depth: 20, is_ml_anomaly: true }),
        3: makePacket({ pole_id: 3, water_depth: 9 }),
        4: makePacket({ pole_id: 4 })
      },
      poleStateMap: { 1: ok, 2: { ...ok, isDown: true }, 3: ok, 4: { ...ok, isOffline: true } },
      thresholds: { 3: 8 },
      latchedVoltagePoles: [1, 4]
    });
    expect(hazards.map((h) => [h.id, h.poles])).toEqual([
      ['voltage', [1, 4]],
      ['down', [2]],
      ['flood', [2, 3]],
      ['ml_anomaly', [2]],
      ['offline', [4, 5]]
    ]);
    expect(countLiveHazards(hazards)).toBe(8);
    expect(collectLiveHazards({ uids: [], latestByNode: {}, poleStateMap: {} })).toEqual([]);
  });

  it('surfaces fire and gas hazards from live environmental readings', () => {
    const hazards = collectLiveHazards({
      uids: [6, 7],
      latestByNode: {
        6: makePacket({ pole_id: 6, temperature: 61, fire_combustion_index: 80 }),
        7: makePacket({ pole_id: 7, mq7: 55 })
      },
      poleStateMap: { 6: ok, 7: ok }
    });
    expect(hazards.map(({ id, poles }) => [id, poles])).toEqual([
      ['fire', [6]],
      ['gas', [7]]
    ]);
  });
});

describe('page addresses', () => {
  it('maps paths to pages and back', () => {
    expect(viewForPath('/')).toBe('dashboard');
    expect(viewForPath('/alerts/')).toBe('alerts');
    expect(viewForPath('/nowhere')).toBeNull();
    expect(pathFor('map', 7)).toBe('/map?node=7');
    expect(pathFor('settings')).toBe('/settings');
  });
});

describe('shared UI', () => {
  it('renders buttons, badges, tiles and callouts with text, not colour alone', () => {
    const onClick = vi.fn();
    render(
      <>
        <Button variant="danger" onClick={onClick} icon={<span>!</span>}>
          Stop
        </Button>
        <Badge tone="critical">Critical</Badge>
        <StatTile label="Open" value={3} hint="now" tone="warning" />
        <Callout tone="critical" role="alert">
          Down
        </Callout>
      </>
    );
    fireEvent.click(screen.getByRole('button', { name: '!Stop' }));
    expect(onClick).toHaveBeenCalled();
    expect(screen.getByRole('button').getAttribute('type')).toBe('button');
    expect(screen.getByText('Critical').className).toContain('nk-badge--critical');
    expect(screen.getByText('Open').parentElement!.className).toContain('nk-stat--warning');
    expect(screen.getByRole('alert').textContent).toBe('Down');
  });

  it('keeps focus inside a dialog, closes on Escape and gives focus back', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    const { rerender } = render(<HistoryPacketModal packet={makePacket({ seq: 9 })} onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: /Packet 9/ });
    const close = screen.getByRole('button', { name: 'Close packet' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    rerender(<HistoryPacketModal packet={null} onClose={onClose} />);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
