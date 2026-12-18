import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PoleInspectionOverlay from '../components/map/inspection/PoleInspectionOverlay';
import { hardwareFor, moduleReading, moduleState, reading } from '../components/map/inspection/poleHardware';
import { useGeoNodes } from '../constants/mapConfig';
import { getNode, setLayout } from '../state/nodes';
import { makeLayout, makeNode, makePacket } from './helpers';

const gpu = vi.hoisted(() => ({ available: true, frames: 0 }));

// jsdom has no graphics card, so only the two classes that talk to one are replaced.
vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>();
  return {
    ...three,
    WebGLRenderer: class {
      domElement = document.createElement('canvas');
      shadowMap = {};
      constructor() {
        if (!gpu.available) throw new Error('no context');
      }
      setPixelRatio() {}
      setSize() {}
      dispose() {}
      render() {
        gpu.frames += 1;
      }
    },
    PMREMGenerator: class {
      fromScene() {
        return { texture: new three.Texture() };
      }
      dispose() {}
    }
  };
});

const canvasContext = new Proxy({} as Record<string, unknown>, {
  get: (target, key) =>
    key in target
      ? target[key as string]
      : key === 'measureText'
        ? () => ({ width: 10 })
        : () => ({ addColorStop: () => {} })
});

const layout = () => {
  const site = makeLayout();
  site.nodes[1].sensors = ['water_depth', 'voltage', 'tilt_switch'];
  site.nodes[2].sensors = ['voltage', 'battery'];
  return site;
};

const packet = (uid: number, seq: number, extra = {}) => makePacket({ pole_id: uid, seq, mesh_node_id: '77', ...extra });

describe('3D node inspection', () => {
  beforeAll(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvasContext as never);
  });
  afterAll(() => vi.restoreAllMocks());
  beforeEach(() => {
    gpu.available = true;
    setLayout(layout());
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvasContext as never);
  });

  const mount = (uid: number, reducedMotion = false) => {
    vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
    const poles = renderHook(() => useGeoNodes()).result.current;
    const onClose = vi.fn();
    const onSwitchPole = vi.fn();
    const element = (seq: number, online = true) => (
      <PoleInspectionOverlay
        poleId={uid}
        origin={seq % 2 ? { x: 5, y: 5 } : null}
        poles={poles}
        packets={{
          1: packet(1, seq, { uptime_s: 120, mesh_nodes: 2 }),
          2: packet(2, seq, { water_depth: 40, voltage: 9, is_upright: false }),
          3: packet(3, seq, { battery_pct: 80, battery_v: 4.0, is_upright: true })
        }}
        poleStateMap={{ [uid]: { isDown: false, isOffline: !online, secondsSince: 3 } }}
        statusByPole={{ 1: { online, hazard: null }, 2: { online, hazard: 'Tilted' }, 3: { online: false, hazard: null } }}
        onSwitchPole={onSwitchPole}
        onClose={onClose}
      />
    );
    const view = render(element(1));
    return { view, element, onClose, onSwitchPole };
  };

  it('draws the gateway, animates arriving packets and closes', () => {
    vi.useFakeTimers();
    const { view, element, onClose, onSwitchPole } = mount(1);
    expect(screen.getByRole('dialog', { name: /3D inspection/ })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(3000));
    view.rerender(element(2));
    act(() => void vi.advanceTimersByTime(500));
    view.rerender(element(3));
    act(() => void vi.advanceTimersByTime(4000));
    expect(gpu.frames).toBeGreaterThan(10);
    fireEvent.click(screen.getByTitle('Show every node, or zoom in on this one'));
    fireEvent.click(screen.getByTitle('Show every node, or zoom in on this one'));
    fireEvent.click(screen.getByTitle('Component labels'));
    fireEvent.click(screen.getByTitle('Replay camera approach'));
    fireEvent.click(screen.getAllByRole('tab')[1]);
    expect(onSwitchPole).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole('button', { name: /Node 2 \(relay\)/ }));
    expect(onSwitchPole).toHaveBeenLastCalledWith(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    act(() => void vi.advanceTimersByTime(700));
    expect(onClose).toHaveBeenCalled();
    view.unmount();
  });

  it('shows a tilted relay, its pings and its mesh link', () => {
    vi.useFakeTimers();
    const { view, element } = mount(2);
    expect(screen.getByText('Tilted', { selector: 'dd' })).toBeTruthy();
    expect(screen.getByText(/Reaching gateway node 1/)).toBeTruthy();
    act(() => void vi.advanceTimersByTime(3000));
    view.rerender(element(2));
    act(() => void vi.advanceTimersByTime(4000));
    view.rerender(element(3, false));
    expect(screen.getByText(/Lost, last packet 3 s ago/)).toBeTruthy();
    view.unmount();
  });

  it('opens the sensor box, and Escape shuts the box before leaving the view', () => {
    vi.useFakeTimers();
    const { view, onClose } = mount(2);
    act(() => void vi.advanceTimersByTime(3000));
    const toggle = screen.getByRole('button', { name: /Open box/ });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /Close box/ }).getAttribute('aria-pressed')).toBe('true');
    // The cover comes off and the boards settle while frames keep running
    const before = gpu.frames;
    act(() => void vi.advanceTimersByTime(4000));
    expect(gpu.frames).toBeGreaterThan(before);
    fireEvent.keyDown(window, { key: 'Escape' });
    act(() => void vi.advanceTimersByTime(700));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Open box/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    act(() => void vi.advanceTimersByTime(700));
    expect(onClose).toHaveBeenCalled();
    view.unmount();
  });

  it('opens the box at once when motion is reduced', () => {
    const { view } = mount(3, true);
    fireEvent.click(screen.getByRole('button', { name: /Open box/ }));
    expect(screen.getByRole('button', { name: /Close box/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Close box/ }));
    expect(screen.getByRole('button', { name: /Open box/ })).toBeTruthy();
    view.unmount();
  });

  it('closes at once when motion is reduced', () => {
    const { onClose } = mount(3, true);
    fireEvent.click(screen.getByRole('button', { name: /Back to map/ }));
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the readings when WebGL cannot start', () => {
    gpu.available = false;
    mount(2);
    expect(screen.getByText('3D view unavailable')).toBeTruthy();
    expect(screen.getByText('40.0 cm')).toBeTruthy();
  });
});

describe('hardware on a node', () => {
  it('follows the sensors ticked in Site Setup', () => {
    expect(hardwareFor(undefined).map((m) => m.id)).toEqual(['esp32']);
    const gw = hardwareFor(makeNode(1, { role: 'gateway', sensors: ['voltage', 'battery'] }));
    expect(gw.map((m) => m.id)).toEqual(['esp32', 'zmpt101b', 'lipo', 'usb']);
    const relay = hardwareFor(makeNode(2, { sensors: ['water_depth', 'voltage', 'tilt_switch', 'battery'] }));
    const live = makePacket({
      is_upright: true,
      battery_pct: 85,
      battery_v: 4.05,
      sensors: {
        water_depth: { val: 3, status: 'CONNECTED', unit: 'cm' },
        voltage: { val: null, status: 'NOT_CONNECTED', unit: 'V' },
        battery_pct: { val: 85, status: 'CONNECTED', unit: '%' },
        battery_v: { val: 4.05, status: 'CONNECTED', unit: 'V' }
      }
    });
    const [mcu, ultrasonic, voltage, tilt, battery] = relay;
    expect([moduleState(mcu, null, true), moduleState(mcu, live, false)]).toEqual(['live', 'stale']);
    expect([moduleState(ultrasonic, live, true), moduleState(voltage, live, true), moduleState(voltage, null, true)]).toEqual([
      'live',
      'not_connected',
      'no_data'
    ]);
    expect(moduleState({ ...tilt, sensorKeys: [] }, live, true)).toBe('not_reported');
    expect(moduleReading(voltage, live)).toBeNull();
    expect(moduleReading(tilt, live)).toBe('Upright');
    expect(moduleReading(tilt, null)).toBeNull();
    expect(moduleReading(battery, live)).toBe('85% (4.05 V)');
    expect(moduleReading(mcu, live)).toBeNull();
    expect(reading(null, 'voltage')).toBeNull();
    expect(getNode(99)).toBeUndefined();
  });
});
