import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { AnalyticsOverviewCard } from '../components/dashboard/overview/OverviewCards';

const jsonResponse = (body: unknown, ok = true) =>
  Promise.resolve({
    ok,
    json: () => Promise.resolve(body)
  } as Response);

describe('AnalyticsOverviewCard', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows live 24h site metrics from telemetry stats and alert summary', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/api/telemetry/stats')) {
        return jsonResponse({
          sample_count: 1420,
          poles: {
            '1': { sample_count: 800, water_depth: { max: 14.2 }, voltage: { max: 6.4 } },
            '2': { sample_count: 620, water_depth: { max: 8.5 }, voltage: { max: 0.4 } }
          }
        });
      }
      if (url.includes('/api/alerts/summary')) {
        return jsonResponse({ total: 3, open: 1, database_connected: true });
      }
      return jsonResponse({}, false);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AnalyticsOverviewCard databaseOk={true} />);

    await waitFor(() => {
      expect(screen.getByText('1,420')).toBeTruthy();
    });
    expect(screen.getByText('2 nodes reporting')).toBeTruthy();
    expect(screen.getByText('14.2 cm')).toBeTruthy();
    expect(screen.getByText('6.40 V')).toBeTruthy();
    expect(screen.getByText('Above 5 V limit')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('1 open')).toBeTruthy();
  });

  it('switches to the FloodCast Model Audit benchmark when selected', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/api/telemetry/stats')) {
        return jsonResponse({ sample_count: 0, poles: {} });
      }
      if (url.includes('/api/alerts/summary')) {
        return jsonResponse({ total: 0, open: 0, database_connected: true });
      }
      if (url.includes('/api/forecast/evaluation')) {
        return jsonResponse({
          threshold_cm: 10,
          crossings_scored: 100,
          crossings_warned: 40,
          detection_rate: 0.4,
          warning_episodes: 640,
          false_warning_episodes: 592,
          false_warning_ratio: 0.925,
          median_lead_time_minutes: 7.43,
          detection_rate_change_points: 14.2,
          source: 'Offline replay on FloodNet chronological test period'
        });
      }
      return jsonResponse({}, false);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AnalyticsOverviewCard databaseOk={true} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Model Audit' }));

    await waitFor(() => {
      expect(screen.getByText('40 / 100')).toBeTruthy();
    });
    expect(screen.getByText('592 / 640')).toBeTruthy();
    expect(screen.getByText('7 min')).toBeTruthy();
    expect(screen.getByText('+14.2 pts')).toBeTruthy();
  });

  it('shows unavailable state when PostgreSQL is offline', () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));

    render(<AnalyticsOverviewCard databaseOk={false} />);

    expect(screen.getByText('Live site analytics unavailable')).toBeTruthy();
  });
});
