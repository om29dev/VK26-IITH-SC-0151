import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsersView } from '../components/views/UsersView';
import { CallListView } from '../components/views/CallListView';

const mockFetch = vi.fn();

describe('AWS views', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
  });

  it('loads and renders users in UsersView', async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ user: null }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          users: [
            {
              id: 'u1',
              cognito_sub: 'sub-1',
              display_name: 'Alice',
              role: 'admin',
              phone_e164: '+919876543210',
              call_enabled: true,
              disabled: false,
              created_at: '2026-12-14T00:00:00Z',
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ sessions: [] }),
      });

    render(<UsersView />);
    await waitFor(() => expect(screen.getByText('Alice')).toBeTruthy());
    expect(screen.getByText('admin')).toBeTruthy();
    expect(screen.getByText('Active')).toBeTruthy();
  });

  it('loads contacts and submits verification in CallListView', async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          contacts: [
            {
              id: 'c1',
              label: 'Duty Engineer',
              phone_e164: '+919876543210',
              network_ids: [],
              verified: false,
              enabled: true,
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'c1',
          label: 'Duty Engineer',
          phone_e164: '+919876543210',
          network_ids: [],
          verified: true,
          enabled: true,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ contacts: [] }),
      });

    render(<CallListView />);
    await waitFor(() => expect(screen.getByText('Duty Engineer')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Verification code for Duty Engineer'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));
  });
});
