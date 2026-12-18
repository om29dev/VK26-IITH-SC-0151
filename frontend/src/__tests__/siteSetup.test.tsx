import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteSetupView } from '../components/views/SiteSetupView';
import { setLayout } from '../state/nodes';
import { makeLayout, makeNode, makePacket, stubFetch } from './helpers';

const sent = (mock: ReturnType<typeof stubFetch>, fragment: string) =>
  mock.mock.calls
    .filter(([url, init]) => String(url).includes(fragment) && init?.method)
    .map(([url, init]) => ({ url: String(url), method: init!.method, body: init!.body ? JSON.parse(String(init!.body)) : undefined }));

describe('Site Setup', () => {
  let fetchMock: ReturnType<typeof stubFetch>;

  beforeEach(() => {
    setLayout(makeLayout());
    fetchMock = stubFetch({
      '/api/ports': { ports: [{ device: 'COM7', description: 'USB' }] },
      '/api/nodes': () => makeLayout(),
      '/api/networks': () => makeLayout()
    });
  });

  const openBulk = () => fireEvent.click(screen.getByRole('button', { name: 'Add several' }));

  it('adds devices to an existing or a new network', async () => {
    render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    expect(screen.queryByLabelText('Devices to add')).toBeNull();
    openBulk();
    fireEvent.change(screen.getByLabelText('Devices to add'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Into network'), { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add devices' }));
    await waitFor(() => expect(sent(fetchMock, '/api/nodes/add')[0]?.body).toEqual({ count: 4, network: null }));
    await waitFor(() => expect(screen.queryByLabelText('Devices to add')).toBeNull());
  });

  it('opens the adding form on an empty site', () => {
    setLayout({ nodes: [], networks: [] });
    render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    expect(screen.getByLabelText('Devices to add')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Add nodes to begin.');
  });

  it('selects a node as soon as it is added', async () => {
    const layout = makeLayout();
    layout.nodes.push(makeNode(4, { lat: null, lng: null, placed: false }), makeNode(5, { lat: null, lng: null, placed: false }));
    stubFetch({ '/api/ports': { ports: [] }, '/api/nodes': () => layout });
    render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    await screen.findByRole('form', { name: 'Edit node 4' });
    layout.nodes.push(makeNode(6, { lat: null, lng: null, placed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    // The newest node, not the first one still waiting for a position
    await waitFor(() => expect(screen.getByRole('form', { name: 'Edit node 6' })).toBeTruthy());
    expect(screen.getByRole('status').textContent).toContain('place node 6');
  });

  it('edits, unplaces and deletes a node', async () => {
    render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    fireEvent.click(screen.getByRole('button', { name: /Node 2/, pressed: false }));
    const form = screen.getByRole('form', { name: 'Edit node 2' });
    fireEvent.change(within(form).getByLabelText('Node number'), { target: { value: '12' } });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: ' ' } });
    fireEvent.change(within(form).getByLabelText('Network'), { target: { value: '2' } });
    fireEvent.change(within(form).getByLabelText('Role'), { target: { value: 'gateway' } });
    fireEvent.change(within(form).getByLabelText('Coverage radius (m)'), { target: { value: '90' } });
    fireEvent.change(within(form).getByLabelText('Hardware ID'), { target: { value: '555' } });
    fireEvent.click(within(form).getByLabelText('Battery monitor'));
    fireEvent.click(within(form).getByLabelText('Water depth & rise rate (ultrasonic)'));
    fireEvent.submit(form);
    await waitFor(() =>
      expect(sent(fetchMock, '/api/nodes/2')[0]?.body).toMatchObject({
        number: 12, name: 'Node 12', network: 2, role: 'gateway', radius: 90, hardware_id: '555',
        sensors: ['voltage', 'tilt_switch']
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Take off map' }));
    await waitFor(() => expect(sent(fetchMock, '/api/nodes/2').at(-1)?.body).toEqual({ lat: null, lng: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete node 2' }));
    await waitFor(() => expect(sent(fetchMock, '/api/nodes/2').at(-1)?.method).toBe('DELETE'));
  });

  it('shows why the server refused a change', async () => {
    stubFetch({
      '/api/ports': { ports: [] },
      '/api/nodes': () => new Response(JSON.stringify({ detail: 'Node number 1 is already in use.' }), { status: 400 })
    });
    render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    expect((await screen.findByRole('alert')).textContent).toContain('already in use');
  });

  it('places the next unplaced node by clicking the map', async () => {
    const layout = makeLayout();
    layout.nodes.push(makeNode(4, { lat: null, lng: null, placed: false }));
    setLayout(layout);
    const { container } = render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    expect((screen.getByRole('status')).textContent).toContain('Click the map to place node 4. 1 left to place.');
    fireEvent.click(container.querySelector('.leaflet-container')!, { clientX: 10, clientY: 10 });
    await waitFor(() => expect(sent(fetchMock, '/api/nodes/4')[0]?.body).toHaveProperty('lat'));
  });

  it('links a detected board to the chosen marker', async () => {
    const layout = makeLayout();
    layout.nodes.push(makeNode(4, { name: 'Unplaced device 4', hardware_id: '999', lat: null, lng: null, placed: false }));
    setLayout(layout);
    render(<SiteSetupView onBack={() => {}} latestByNode={{ 4: makePacket({ pole_id: 4 }) }} />);
    expect(screen.getByText(/Hardware 999, currently node 4, reporting now/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Node 2/, pressed: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Link to node 2' }));
    await waitFor(() => expect(sent(fetchMock, '/api/nodes/2/assign-device')[0]?.body).toEqual({ detected_uid: 4 }));
  });

  it('offers a search once the list is long', () => {
    const layout = makeLayout();
    for (let n = 4; n <= 9; n += 1) layout.nodes.push(makeNode(n));
    setLayout(layout);
    render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    fireEvent.change(screen.getByLabelText('Search nodes'), { target: { value: 'gateway' } });
    expect(screen.queryByRole('button', { name: /Node 2/, pressed: false })).toBeNull();
  });

  it('names networks and assigns ports', async () => {
    render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    expect(screen.getByLabelText('Search nodes')).toBeTruthy();
    const name = screen.getByLabelText('Name of network 1');
    fireEvent.change(name, { target: { value: 'East' } });
    fireEvent.blur(name);
    await screen.findByRole('option', { name: 'COM7' });
    fireEvent.change(screen.getByLabelText('Serial port of network 1'), { target: { value: 'COM7' } });
    await waitFor(() => expect(sent(fetchMock, '/api/networks/1').map((c) => c.body)).toContainEqual({ serial_port: 'COM7' }));
  });

  it('exports the layout and imports a file', async () => {
    const createObjectURL = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<SiteSetupView onBack={() => {}} latestByNode={{}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export layout' }));
    expect(click).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Import layout' }));

    const input = screen.getByLabelText('Layout file');
    fireEvent.change(input, { target: { files: [] } });
    fireEvent.change(input, { target: { files: [new File(['not json'], 'a.json')] } });
    expect((await screen.findByRole('alert')).textContent).toContain('not a site layout');
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(makeLayout())], 'b.json')] } });
    await waitFor(() => expect(sent(fetchMock, '/api/nodes/layout')[0]?.body.nodes).toHaveLength(3));
  });
});
