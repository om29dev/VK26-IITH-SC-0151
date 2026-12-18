import { act, fireEvent, render, screen } from '@testing-library/react';
import L from 'leaflet';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeafletPoleMap } from '../components/map/LeafletPoleMap';
import type { PoleGeoConfig } from '../constants/mapConfig';

const pole: PoleGeoConfig = {
  id: 1, number: 1, name: 'Node 1', role: 'Gateway, network 1', network: 1, isGateway: true,
  lat: 10, lng: 20, coverageRadius: 100
};

const show = (poles: PoleGeoConfig[]) =>
  render(
    <LeafletPoleMap poles={poles} statusByPole={{}} selectedPoleId={0} onSelectPole={() => {}} showMeshLinks showCoverage showGrid={false} />
  );

const here = { coords: { latitude: 45, longitude: 90 } };

describe('the map and this computer', () => {
  let setView: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    setView = vi.spyOn(L.Map.prototype, 'setView');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const viewedHere = () => (setView.mock.calls as unknown as [L.LatLng][]).filter((call) => call[0].lat === 45).length;
  const stubLocation = (getCurrentPosition: unknown) => vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });

  it('opens where this computer is when there are no nodes', () => {
    const locate = vi.fn((ok) => ok(here));
    stubLocation(locate);
    show([]);
    act(() => vi.advanceTimersByTime(700));
    expect(locate).toHaveBeenCalledTimes(1);
    expect(viewedHere()).toBe(1);
  });

  it('frames the nodes by itself and goes to this computer only when asked', () => {
    const locate = vi.fn((ok) => ok(here));
    stubLocation(locate);
    show([pole]);
    act(() => vi.advanceTimersByTime(700));
    expect(locate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'My location' }));
    expect(viewedHere()).toBe(1);
  });

  it('warns when the location is only a rough estimate', () => {
    stubLocation((ok: (p: unknown) => void) => ok({ coords: { ...here.coords, accuracy: 5000 } }));
    show([pole]);
    fireEvent.click(screen.getByRole('button', { name: 'My location' }));
    expect(screen.getByRole('status').textContent).toContain('accurate to about 5.00 km');
  });

  it('says why the location is unavailable', () => {
    stubLocation((_ok: unknown, no: (e: { code: number }) => void) => no({ code: 1 }));
    show([pole]);
    fireEvent.click(screen.getByRole('button', { name: 'My location' }));
    expect(screen.getByRole('status').textContent).toContain('blocked');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();

    stubLocation((_ok: unknown, no: (e: { code: number }) => void) => no({ code: 2 }));
    fireEvent.click(screen.getByRole('button', { name: 'My location' }));
    expect(screen.getByRole('status').textContent).toContain('system settings');

    vi.stubGlobal('navigator', {});
    fireEvent.click(screen.getByRole('button', { name: 'My location' }));
    expect(screen.getByRole('status').textContent).toContain('cannot share');

    vi.stubGlobal('isSecureContext', false);
    fireEvent.click(screen.getByRole('button', { name: 'My location' }));
    expect(screen.getByRole('status').textContent).toContain('HTTPS');
  });
});

describe('searching the map', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('finds a node by name and selects it', () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    const onSelect = vi.fn();
    const bridge = { ...pole, id: 7, number: 7, name: 'Bridge', lat: 11, lng: 21 };
    render(<LeafletPoleMap poles={[pole, bridge]} statusByPole={{}} selectedPoleId={0} onSelectPole={onSelect} showMeshLinks showCoverage showGrid={false} />);
    fireEvent.change(screen.getByLabelText('Search the map'), { target: { value: 'bridge' } });
    const results = screen.getByLabelText('Search results');
    expect(results.textContent).not.toContain('Node 1');
    fireEvent.click(screen.getByText('Node 7, Bridge'));
    expect(onSelect).toHaveBeenCalledWith(7);
  });

  it('looks the text up as a place on Enter', async () => {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url.includes('/search')
          ? new Response(JSON.stringify([{ display_name: 'Nigdi, Pune, India', lat: '18.65', lon: '73.77' }]))
          : new Response(JSON.stringify({ addresses: {}, pending: 0 }))
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    show([pole]);
    const input = screen.getByLabelText('Search the map');
    fireEvent.change(input, { target: { value: 'nigdi' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(await screen.findByText('Nigdi')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('q=nigdi'))).toBe(true);
  });
});
