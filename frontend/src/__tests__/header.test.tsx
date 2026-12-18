import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Header } from '../components/layout/Header';
import { setLayout } from '../state/nodes';
import { makeAlert, makeLayout } from './helpers';

const bell = () => screen.getByRole('button', { name: /^Open logged alerts \(/ });

describe('header', () => {
  beforeEach(() => setLayout(makeLayout()));

  const base = {};

  it('lists the actual open alerts under the bell, newest first', () => {
    const onNavigateAlerts = vi.fn();
    const openAlerts = [
      makeAlert({ id: 1, pole_id: 1, title: 'Older voltage', severity: 'critical', triggered_at: '2026-12-13T10:00:00Z' }),
      makeAlert({ id: 2, pole_id: 2, title: 'Newer water', severity: 'warning', triggered_at: '2026-12-13T11:00:00Z' })
    ];
    render(<Header {...base} openAlerts={openAlerts} onNavigateAlerts={onNavigateAlerts} />);
    fireEvent.click(bell());
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(rows[0]).toContain('Newer water');
    expect(rows[0]).toContain('Node 2, warning');
    expect(rows[1]).toContain('Older voltage');
    fireEvent.click(screen.getByText('Newer water'));
    expect(screen.queryByText('Newer water')).toBeNull();
    fireEvent.click(bell());
    fireEvent.click(screen.getByRole('button', { name: /View all alerts/ }));
    expect(onNavigateAlerts).toHaveBeenCalledTimes(2);
  });

  it('says when nothing is open and closes on an outside click', () => {
    render(<Header {...base} openAlerts={[]} />);
    fireEvent.click(bell());
    expect(screen.getByText('No open logged alerts')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByText('No open logged alerts')).toBeNull();
    fireEvent.click(bell());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('No open logged alerts')).toBeNull();
  });

  it('never shows an empty alert list while the database is down', () => {
    render(<Header {...base} databaseOk={false} openAlerts={[]} liveHazardCount={2} />);
    fireEvent.click(bell());
    expect(screen.getByText(/the alert log cannot be read/)).toBeTruthy();
    expect(screen.getByText('Live hazards: 2, see the dashboard')).toBeTruthy();
    expect(screen.queryByText('No open logged alerts')).toBeNull();
  });

  it('claims no signed-in person until there is a login', () => {
    render(<Header {...base} openAlerts={[]} />);
    fireEvent.click(screen.getByRole('button', { name: / menu$/ }));
    expect(screen.getByText('Sign-in is off')).toBeTruthy();
  });

  it('navigates to settings from the user menu', () => {
    const onNavigateSettings = vi.fn();
    render(<Header {...base} openAlerts={[]} onNavigateSettings={onNavigateSettings} />);
    fireEvent.click(screen.getByRole('button', { name: / menu$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onNavigateSettings).toHaveBeenCalled();
  });
});
