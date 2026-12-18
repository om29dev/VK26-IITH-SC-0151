import React, { useState, useEffect, useMemo, useCallback } from 'react';
import type { PersistentAlert, PoleId } from '../../types/telemetry';
import { apiJson } from '../../api/client';
import { telemetryExportUrl } from '../../api/telemetry';
import { useNodes } from '../../state/nodes';
import { networkColour } from '../../constants/mapConfig';
import { AuditChartsSection } from '../reports/AuditChartsSection';
import { ReportsFilterBar, type ReportWindow } from '../reports/ReportsFilterBar';
import { ReportExecutiveSummary } from '../reports/ReportExecutiveSummary';
import { ReportNodeStatsTable, type PoleStatSummary } from '../reports/ReportNodeStatsTable';
import { Callout } from '../ui/primitives';
import { alertsInWindow } from '../../utils/reporting';

const WINDOW_SECONDS: Record<ReportWindow, number> = {
  '1h': 3600,
  '6h': 6 * 3600,
  '24h': 24 * 3600,
  '7d': 7 * 24 * 3600
};

/** Most alerts one report reads for the per-node chart; the headline counts come from the summary and are exact. */
const REPORT_ALERT_LIMIT = 1000;

interface AlertSummary {
  total?: number;
  by_severity?: Record<string, number>;
  by_status?: Record<string, number>;
  database_connected?: boolean;
}

interface ReportsViewProps {
  /** PostgreSQL status; reports come from the database, so false means none can be built */
  databaseOk?: boolean | null;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ databaseOk = true }) => {
  const nodes = useNodes();
  const [timeWindow, setTimeWindow] = useState<ReportWindow>('24h');
  const [selectedPole, setSelectedPole] = useState<PoleId | 'all'>('all');
  const [statsData, setStatsData] = useState<Record<number, PoleStatSummary>>({});
  const [totalSamples, setTotalSamples] = useState<number>(0);
  const [windowAlerts, setWindowAlerts] = useState<PersistentAlert[]>([]);
  const [summary, setSummary] = useState<AlertSummary | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [generatedAt, setGeneratedAt] = useState<Date>(new Date());
  const [isFilterOpen, setIsFilterOpen] = useState<boolean>(false);

  const fetchReport = useCallback(async () => {
    setIsLoading(true);
    const endMs = Date.now();
    const startMs = endMs - WINDOW_SECONDS[timeWindow] * 1000;
    const pole = selectedPole === 'all' ? undefined : selectedPole;
    const range = { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), node: pole };
    const [stats, alerts, counts] = await Promise.allSettled([
      apiJson<{ poles?: Record<number, PoleStatSummary>; sample_count?: number }>('/api/telemetry/stats', {
        query: { since_timestamp: startMs / 1000, until_timestamp: endMs / 1000, pole_id: pole }
      }),
      apiJson<{ alerts?: PersistentAlert[] }>('/api/alerts', { query: { ...range, limit: REPORT_ALERT_LIMIT } }),
      apiJson<AlertSummary>('/api/alerts/summary', { query: range })
    ]);
    // Without the summary (an older backend) the counts fall back to the rows read
    setSummary(counts.status === 'fulfilled' && typeof counts.value.total === 'number' ? counts.value : null);
    if (stats.status === 'fulfilled') {
      setStatsData(stats.value.poles ?? {});
      setTotalSamples(stats.value.sample_count ?? 0);
    }
    if (alerts.status === 'fulfilled') {
      setWindowAlerts(alertsInWindow(Array.isArray(alerts.value.alerts) ? alerts.value.alerts : [], startMs, endMs, selectedPole));
    }
    const failed = [stats, alerts].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    setLoadError(failed ? (failed.reason instanceof Error ? failed.reason.message : 'Part of the report could not be loaded.') : null);
    setGeneratedAt(new Date());
    setIsLoading(false);
  }, [timeWindow, selectedPole]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- shows the refresh spinner while the report loads
    fetchReport();
  }, [fetchReport]);

  const handleExportCsv = () => {
    const endMs = Date.now();
    const start = new Date(endMs - WINDOW_SECONDS[timeWindow] * 1000).toISOString();
    window.open(telemetryExportUrl({ poleId: selectedPole, start, end: new Date(endMs).toISOString() }), '_blank', 'noopener');
  };

  const handlePrint = () => {
    window.print();
  };

  // Every alert figure below counts only the chosen window and node
  const criticalCount = summary?.by_severity?.critical ?? windowAlerts.filter((a) => a.severity === 'critical').length;
  const warningCount = summary?.by_severity?.warning ?? windowAlerts.filter((a) => a.severity === 'warning').length;
  const resolvedCount = summary?.by_status?.RESOLVED ?? windowAlerts.filter((a) => a.status === 'RESOLVED').length;
  const totalAlerts = summary?.total ?? windowAlerts.length;
  const databaseDown = databaseOk === false || summary?.database_connected === false;

  const poleAlertsData = useMemo(
    () =>
      nodes.map((node) => {
        const own = windowAlerts.filter((a) => a.pole_id === node.uid);
        return {
          name: `Node ${node.number}`,
          critical: own.filter((a) => a.severity === 'critical').length,
          warning: own.filter((a) => a.severity === 'warning').length
        };
      }),
    [nodes, windowAlerts]
  );

  const nodeSampleDistribution = useMemo(
    () =>
      nodes.map((node) => ({
        name: `Node ${node.number}`,
        samples: statsData[node.uid]?.sample_count || 0,
        fill: networkColour(node.network)
      })),
    [nodes, statsData]
  );

  const averageMetricsData = useMemo(
    () =>
      nodes.map((node) => ({
        name: `Node ${node.number}`,
        voltage: statsData[node.uid]?.voltage?.avg ?? null,
        power: statsData[node.uid]?.power?.avg ?? null,
        water: statsData[node.uid]?.water_depth?.avg ?? null
      })),
    [nodes, statsData]
  );

  return (
    <div className="nk-stack">
      {/* Action Controls Toolbar */}
      <ReportsFilterBar
        timeWindow={timeWindow}
        onTimeWindowChange={setTimeWindow}
        selectedPole={selectedPole}
        onSelectedPoleChange={setSelectedPole}
        isFilterOpen={isFilterOpen}
        onToggleFilterOpen={() => setIsFilterOpen((prev) => !prev)}
        onCloseFilter={() => setIsFilterOpen(false)}
        isLoading={isLoading}
        onRefresh={fetchReport}
        onExportCsv={handleExportCsv}
        onPrint={handlePrint}
      />

      {databaseDown && (
        <Callout tone="warning" role="alert">
          The database is offline. Reports are built from stored telemetry and alerts, so the figures below are empty until PostgreSQL is back, not a sign that all is well.
        </Callout>
      )}
      {loadError && !databaseDown && (
        <Callout tone="warning" role="alert">
          {loadError}
        </Callout>
      )}
      {windowAlerts.length >= REPORT_ALERT_LIMIT && (
        <Callout tone="info">The per-node chart covers the newest {REPORT_ALERT_LIMIT} alerts in this window; the totals count them all.</Callout>
      )}

      {/* Report Document Sheet (Laboratory Print-Friendly Layout) */}
      <div
        id="printable-report-sheet"
        className="nk-card nk-stack"
        style={{ padding: '32px 36px', gap: '24px' }}
      >
        {/* Document Header & Executive KPI Cards */}
        <ReportExecutiveSummary
          selectedPole={selectedPole}
          timeWindow={timeWindow}
          generatedAt={generatedAt}
          totalSamples={totalSamples}
          criticalCount={criticalCount}
          warningCount={warningCount}
        />

        {/* Statistical Summary per Node */}
        <ReportNodeStatsTable
          statsData={statsData}
          selectedPole={selectedPole}
        />

        {/* Visual Charts Section (Pie & Bar Charts) */}
        <AuditChartsSection
          criticalCount={criticalCount}
          warningCount={warningCount}
          resolvedCount={resolvedCount}
          totalAlerts={totalAlerts}
          poleAlertsData={poleAlertsData}
          nodeSampleDistribution={nodeSampleDistribution}
          averageMetricsData={averageMetricsData}
        />

      </div>
    </div>
  );
};
