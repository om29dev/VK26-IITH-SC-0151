import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FleetNodesView } from '../components/views/FleetNodesView';
import { MarkdownContent } from '../components/assistant/MarkdownContent';
import { PoleSelectDropdown } from '../components/ui/PoleSelectDropdown';
import { KpiCard, SegmentedControl, Sparkline } from '../components/ui/primitives';
import { setLayout } from '../state/nodes';
import { makeLayout, makePacket, stubFetch } from './helpers';

const states = {
  1: { isDown: false, isOffline: false, secondsSince: 1 },
  2: { isDown: true, isOffline: false, secondsSince: 2 },
  3: { isDown: false, isOffline: true, secondsSince: 90 }
};

const click = (name: string | RegExp) => fireEvent.click(screen.getAllByRole('button', { name })[0]);

describe('fleet page', () => {
  beforeEach(() => setLayout(makeLayout()));

  const view = (onSelectPole = vi.fn()) =>
    render(
      <FleetNodesView
        poleStateMap={states}
        latestByNode={{
          1: makePacket({ pole_id: 1, anomaly_score: 0.1 }),
          2: makePacket({ pole_id: 2, is_upright: false, is_ml_anomaly: true, anomaly_score: 0.9 }),
          3: makePacket({ pole_id: 3, timestamp: Date.now() / 1000 - 4000, anomaly_score: null })
        }}
        onSelectPole={onSelectPole}
      />
    );

  it('searches and filters the cards', () => {
    view();
    expect(screen.getAllByRole('article')).toHaveLength(3);
    fireEvent.change(screen.getByLabelText('Search nodes'), { target: { value: 'gateway' } });
    expect(screen.getAllByRole('article')).toHaveLength(1);
    click('Clear search');
    for (const [option, count] of [['Tilted hazards', 1], ['Offline only', 1], ['Online only', 1], ['All states', 3]] as const) {
      if (!screen.queryByRole('dialog', { name: 'Filter nodes' })) click(/^Filter/);
      click(option);
      expect(screen.getAllByRole('article')).toHaveLength(count);
    }
    click('Offline only');
    click('Reset');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Filter nodes' })).toBeNull();
    click(/^Filter/);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Filter nodes' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Search nodes'), { target: { value: 'zzz' } });
    expect(screen.queryAllByRole('article')).toHaveLength(0);
  });

  it('opens a node, its menu and its map', () => {
    const onSelectPole = vi.fn();
    view(onSelectPole);
    click('View Live Data');
    click('View Detailed Analytics');
    expect(onSelectPole.mock.calls.map((c) => c[0])).toEqual([1, 2]);
    const menu = () => click(/^Actions for Node 1/);
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Open dashboard graphs/ }));
    menu();
    fireEvent.keyDown(document, { key: 'Escape' });
    menu();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Expand site map/ }));
    const dialog = screen.getByRole('dialog', { name: /Map for/ });
    fireEvent.mouseDown(within(dialog).getByRole('heading'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close map' }));
    click('Expand map for node 2');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Map for/ })).toBeNull();
    click('Expand map for node 2');
    fireEvent.mouseDown(screen.getByRole('dialog', { name: /Map for/ }));
    expect(screen.queryByRole('dialog', { name: /Map for/ })).toBeNull();
  });

  it('reports why an offline node is not answering', async () => {
    stubFetch({
      '/api/ports': { current_port: 'COM7', is_connected: false, last_error: 'gone' },
      '/api/mqtt': { enabled: true, connected: false, host: 'h', port: 1 }
    });
    view();
    click('Check Connection');
    expect(await screen.findByText(/Serial bridge closed \(COM7\): gone/)).toBeTruthy();
    expect(screen.getByText(/MQTT broker unreachable/)).toBeTruthy();
    expect(screen.getByText(/silent for 90 s/)).toBeTruthy();

    stubFetch({
      '/api/ports': { current_port: 'COM7', is_connected: true },
      '/api/mqtt': { enabled: true, connected: true, host: 'h', port: 1 }
    });
    click('Check Connection');
    expect(await screen.findByText('Serial bridge open on COM7')).toBeTruthy();

    stubFetch({});
    click('Check Connection');
    expect(await screen.findByText(/Backend unreachable/)).toBeTruthy();
  });

  it('checks a healthy and a never seen node from the menu', async () => {
    stubFetch({ '/api/ports': { current_port: null, is_connected: true }, '/api/mqtt': { enabled: false } });
    setLayout(makeLayout());
    render(<FleetNodesView poleStateMap={states} latestByNode={{ 1: makePacket({ pole_id: 1 }) }} onSelectPole={vi.fn()} />);
    for (const name of [/^Actions for Node 1/, /^Actions for Node 3/]) {
      click(name);
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: /Check connection/ }));
      });
    }
    expect(await screen.findByText(/Node 1 packets arriving/)).toBeTruthy();
    expect(screen.getByText(/No packets received from Node 3/)).toBeTruthy();
  });
});

describe('node picker', () => {
  it('searches, selects and closes', () => {
    setLayout(makeLayout());
    const onSelect = vi.fn();
    render(<PoleSelectDropdown selectedPoleId={'all' as const} onSelectPole={onSelect} poleStateMap={states} allowAllOption label="Node" />);
    const toggle = () => click(/All nodes/);
    toggle();
    fireEvent.change(screen.getByPlaceholderText(/Search by number/), { target: { value: 'zzz' } });
    expect(screen.getByText('No nodes match "zzz"')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/Search by number/), { target: { value: '' } });
    expect(screen.getByText('Tilted')).toBeTruthy();
    expect(screen.getByText('Offline')).toBeTruthy();
    const second = screen.getByText('Node 2');
    fireEvent.mouseEnter(second);
    fireEvent.mouseLeave(second);
    fireEvent.click(second);
    expect(onSelect).toHaveBeenCalledWith(2);
    toggle();
    fireEvent.click(screen.getByText('All 3 nodes'));
    expect(onSelect).toHaveBeenCalledWith('all');
    toggle();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByPlaceholderText(/Search by number/)).toBeNull();
  });

  it('shows the state of the chosen node', () => {
    setLayout(makeLayout());
    for (const id of [1, 2, 3, 9]) render(<PoleSelectDropdown selectedPoleId={id} onSelectPole={vi.fn()} poleStateMap={states} />);
    expect(screen.getByText('Choose a node')).toBeTruthy();
  });
});

describe('shared controls', () => {
  it('renders assistant markdown', () => {
    const text = '# One\n## Two\n### Three\n\n- a **bold** item\n* an *italic* one\n1. first `code`\n2. second\n```\nline\n```\nplain\n```\nopen';
    const { container } = render(<MarkdownContent content={text} />);
    expect(container.querySelectorAll('li')).toHaveLength(4);
    expect(container.querySelectorAll('pre')).toHaveLength(2);
    expect(container.querySelector('strong')!.textContent).toBe('bold');
    expect(container.querySelector('em')!.textContent).toBe('italic');
    expect(render(<MarkdownContent content="**as typed**" isUser />).container.textContent).toBe('**as typed**');
  });

  it('draws trends and tabs', () => {
    expect(render(<Sparkline values={[1]} color="#000" />).container.innerHTML).toBe('');
    for (const delta of [{ value: 0 }, { value: 2 }, { value: -2, goodWhenUp: false, format: (v: number) => `${v} cm` }]) {
      render(<KpiCard label="Depth" value="4" unit="cm" delta={delta} note="note" spark={[3, 3]} sparkColor="#000" />);
    }
    expect(screen.getByText('-2 cm')).toBeTruthy();
    const onChange = vi.fn();
    render(<SegmentedControl options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} value="a" onChange={onChange} ariaLabel="pick" />);
    fireEvent.click(screen.getByRole('tab', { name: 'B' }));
    expect(onChange).toHaveBeenCalledWith('b');
  });
});
