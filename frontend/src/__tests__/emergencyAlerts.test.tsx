import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoltageEmergencyModal } from '../components/modals/VoltageEmergencyModal';
import { PoleDownBanner } from '../components/alerts/PoleDownBanner';
import type { Emergency } from '../hooks/useEmergencyAlarm';
import { setLayout } from '../state/nodes';
import { makeLayout, makePacket } from './helpers';

const emergency = (poleId: number, kind: Emergency['kind'], value: number | null = null, signalLost = false): Emergency => ({
  key: `${poleId}:${kind}`,
  poleId,
  kind,
  value,
  acknowledged: false,
  signalLost,
  safeSince: null
});

describe('critical SOS dialog', () => {
  beforeEach(() => {
    setLayout(makeLayout());
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ addresses: { 2: 'Agarwal Marg, Pune' }, pending: 0 }))));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the voltage, tilt and water of each pole and wires its buttons', async () => {
    const onAcknowledge = vi.fn();
    const onToggleMute = vi.fn();
    const onNavigateToLocation = vi.fn();
    render(
      <VoltageEmergencyModal
        emergencies={[emergency(2, 'voltage', 229.7), emergency(2, 'tilt', null, true)]}
        onAcknowledge={onAcknowledge}
        audioMuted={false}
        onToggleMute={onToggleMute}
        onNavigateToLocation={onNavigateToLocation}
        packets={{ 2: makePacket({ pole_id: 2, voltage: 229.7, water_depth: 21.8, is_upright: false }) }}
        waterLimits={{ 2: null }}
      />
    );
    const dialog = screen.getByRole('alertdialog', { name: /WATER ELECTRIFICATION/ });
    expect(dialog.textContent).toContain('229.7');
    expect(dialog.textContent).toContain('Active electrocution');
    expect(dialog.textContent).toContain('TILTED / FALLEN');
    expect(dialog.textContent).toContain('21.8 cm');
    expect(dialog.textContent).toContain('Above the 15 cm limit');
    expect(dialog.textContent).toContain('Signal lost, treat as still live');
    expect(await screen.findByText('Agarwal Marg, Pune')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Mute alarm/ }));
    expect(onToggleMute).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Show location on map/ }));
    expect(onNavigateToLocation).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole('button', { name: /Acknowledge & dismiss SOS/ }));
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge and close' }));
    expect(onAcknowledge).toHaveBeenCalledTimes(2);
  });

  it('titles a fallen pole without live voltage as a tilt hazard', () => {
    render(
      <VoltageEmergencyModal
        emergencies={[emergency(3, 'tilt')]}
        onAcknowledge={vi.fn()}
        audioMuted
        onToggleMute={vi.fn()}
        onNavigateToLocation={vi.fn()}
        packets={{ 3: makePacket({ pole_id: 3, voltage: 0, water_depth: null, is_upright: false }) }}
      />
    );
    const dialog = screen.getByRole('alertdialog', { name: /POLE DOWN/ });
    expect(dialog.textContent).toContain('Safe');
    expect(dialog.textContent).toContain('No water sensor reporting');
    expect(screen.getByRole('button', { name: /Unmute alarm/ })).toBeTruthy();
  });

  it('shows fire readings in the latched SOS dialog without inventing missing values', () => {
    render(
      <VoltageEmergencyModal
        emergencies={[emergency(2, 'fire', 62)]}
        onAcknowledge={vi.fn()}
        audioMuted
        onToggleMute={vi.fn()}
        onNavigateToLocation={vi.fn()}
        packets={{ 2: makePacket({ pole_id: 2, temperature: 62, mq7: 54, fire_combustion_index: 82 }) }}
      />
    );
    const dialog = screen.getByRole('alertdialog', { name: /FIRE AND COMBUSTION HAZARD/ });
    expect(dialog.textContent).toContain('FIRE / COMBUSTION SOS');
    expect(dialog.textContent).toContain('62.0°C');
    expect(dialog.textContent).toContain('54.0 ppm');
    expect(dialog.textContent).toContain('Combustible gasNot Connected');
  });

  it('renders nothing without an emergency', () => {
    const { container } = render(
      <VoltageEmergencyModal emergencies={[]} onAcknowledge={vi.fn()} audioMuted={false} onToggleMute={vi.fn()} onNavigateToLocation={vi.fn()} />
    );
    expect(container.innerHTML).toBe('');
  });
});

describe('pole down banner', () => {
  beforeEach(() => setLayout(makeLayout()));

  it('names every fallen pole and opens it', () => {
    const onOpenPole = vi.fn();
    render(
      <PoleDownBanner
        latestByNode={{ 1: makePacket({ pole_id: 1, is_upright: true }), 2: makePacket({ pole_id: 2, is_upright: false }), 3: null }}
        onOpenPole={onOpenPole}
      />
    );
    expect(screen.getByRole('alert').textContent).toContain('Pole Tilt Detected on Node 2');
    fireEvent.click(screen.getByRole('button', { name: 'View Node 2' }));
    expect(onOpenPole).toHaveBeenCalledWith(2);
  });

  it('stays hidden while every pole is upright', () => {
    const { container } = render(<PoleDownBanner latestByNode={{ 1: makePacket({ pole_id: 1, is_upright: true }) }} onOpenPole={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });
});
