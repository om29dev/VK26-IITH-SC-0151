import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { Sidebar } from '../components/layout/Sidebar';

describe('sidebar telemetry status', () => {
  const baseProps = {
    activeView: 'dashboard' as const,
    collapsed: false,
    setCollapsed: vi.fn(),
    offlinePoles: []
  };

  it('marks the active page and exposes the collapse action', () => {
    render(
      <MemoryRouter>
        <Sidebar {...baseProps} />
      </MemoryRouter>
    );

    expect(screen.getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(baseProps.setCollapsed).toHaveBeenCalledWith(true);
  });

  it('groups pages into sections and shows alert and offline badges', () => {
    render(
      <MemoryRouter>
        <Sidebar {...baseProps} unresolvedAlertsCount={2} offlinePoles={[1]} />
      </MemoryRouter>
    );

    const navigation = screen.getByRole('navigation');
    expect(within(navigation).getByText('Monitor')).toBeTruthy();
    expect(within(navigation).getByText('Configure')).toBeTruthy();
    expect(within(navigation).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page');
    expect(within(navigation).getByRole('link', { name: /Alerts/ }).textContent).toContain('2');
    expect(within(navigation).getByRole('link', { name: /Fleet Nodes/ }).textContent).toContain('1');
  });

  it('opens page search and filters destinations', () => {
    render(
      <MemoryRouter>
        <Sidebar {...baseProps} />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Search pages' }));
    const dialog = screen.getByRole('dialog', { name: 'Go to page' });
    const input = within(dialog).getByRole('combobox', { name: 'Search pages' });
    fireEvent.change(input, { target: { value: 'history' } });
    expect(within(dialog).getByRole('option', { name: /Telemetry History/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('dialog', { name: 'Go to page' })).toBeNull();
  });

  it('shows link states, last updated, and triggers refresh', async () => {
    const onRefresh = vi.fn();
    const view = render(
      <MemoryRouter>
        <Sidebar {...baseProps} wsConnected={false} />
      </MemoryRouter>
    );
    expect(screen.getByRole('status').textContent).toBe('Backend Offline');

    view.rerender(
      <MemoryRouter>
        <Sidebar {...baseProps} wsConnected databaseOk={false} telemetryFlowing />
      </MemoryRouter>
    );
    expect(screen.getByRole('status').textContent).toBe('Database Offline');

    view.rerender(
      <MemoryRouter>
        <Sidebar {...baseProps} wsConnected />
      </MemoryRouter>
    );
    expect(screen.getByRole('status').textContent).toBe('Awaiting Telemetry');
    expect(screen.getByText('No telemetry received')).toBeTruthy();

    view.rerender(
      <MemoryRouter>
        <Sidebar {...baseProps} wsConnected telemetryFlowing lastUpdated={1797176461} onRefresh={onRefresh} />
      </MemoryRouter>
    );
    expect(screen.getByRole('status').textContent).toBe('Live System');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh data' }));
    });
    expect(onRefresh).toHaveBeenCalled();
  });
});
