import { act, fireEvent, render, screen } from '@testing-library/react';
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
