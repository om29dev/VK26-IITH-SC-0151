import React, { useState, useMemo } from 'react';
import { CheckCheck, Download } from 'lucide-react';
import type { AlertWorkflowStatus, PoleId, PersistentAlert } from '../../types/telemetry';
import { nodeLabel } from '../../state/nodes';
import { countLiveHazards, type LiveHazard } from '../../hooks/liveHazards';
import { AlertsStatusHeader } from '../alerts/AlertsStatusHeader';
import { AlertsKpiStrip } from '../alerts/AlertsKpiStrip';
import { LiveIncidentsCard } from '../alerts/LiveIncidentsCard';
import { AlertsFilterBar, type AlertStatusFilter } from '../alerts/AlertsFilterBar';
import { AlertsTable } from '../alerts/AlertsTable';
import { AlertsPagination } from '../alerts/AlertsPagination';
import { Button, Callout } from '../ui/primitives';

type SeverityFilter = 'all' | 'critical' | 'warning' | 'info';

interface AlertsHistoryViewProps {
  /** The live hazard list shared with the dashboard and header */
  hazards: LiveHazard[];
  /** PostgreSQL status: false means the incident log cannot be read */
  databaseOk?: boolean | null;
  audioMuted: boolean;
  onToggleMute: () => void;
  onSelectPole: (poleId: PoleId) => void;
  persistentAlerts: PersistentAlert[];
  unresolvedAlerts: PersistentAlert[];
  onAssignAlert?: (id: number, assignedTo: string, notes?: string) => void;
  onUpdateAlertStatus?: (id: number, status: AlertWorkflowStatus, operator?: string, notes?: string) => void;
  onResolveAlert: (id: number) => void;
  onResolveSelected?: (ids: number[]) => void;
}

const csvCell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

export const AlertsHistoryView: React.FC<AlertsHistoryViewProps> = ({
  hazards,
  databaseOk = true,
  audioMuted,
  onToggleMute,
  onSelectPole,
  persistentAlerts,
  unresolvedAlerts,
  onAssignAlert,
  onUpdateAlertStatus,
  onResolveAlert,
  onResolveSelected
}) => {
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedPoleFilter, setSelectedPoleFilter] = useState<PoleId | 'all'>('all');
  const [selectedSeverityFilter, setSelectedSeverityFilter] = useState<SeverityFilter>('all');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState<AlertStatusFilter>('all');
  const [activeTab, setActiveTab] = useState<'unresolved' | 'all'>('unresolved');

  // Multi-select state for bulk resolution
  const [selectedAlertIds, setSelectedAlertIds] = useState<Set<number>>(new Set());

  // Pagination state
  const [pageSize, setPageSize] = useState<number>(10);
  const [currentPage, setCurrentPage] = useState<number>(1);

  const liveCount = countLiveHazards(hazards);

  const filteredAlerts = useMemo(() => {
    return persistentAlerts.filter((item) => {
      if (activeTab === 'unresolved' && item.status === 'RESOLVED') {
        return false;
      }

      // Status filter
      if (selectedStatusFilter !== 'all' && item.status !== selectedStatusFilter) {
        return false;
      }

      // Pole filter
      if (selectedPoleFilter !== 'all' && item.pole_id !== selectedPoleFilter) {
        return false;
      }

      // Severity filter
      if (selectedSeverityFilter !== 'all' && item.severity !== selectedSeverityFilter) {
        return false;
      }

      // Query search
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesTitle = item.title.toLowerCase().includes(q);
        const matchesDesc = (item.description || '').toLowerCase().includes(q);
        const matchesType = item.alert_type.toLowerCase().includes(q);
        const matchesPole = nodeLabel(item.pole_id).toLowerCase().includes(q);
        if (!matchesTitle && !matchesDesc && !matchesType && !matchesPole) {
          return false;
        }
      }

      return true;
    });
  }, [persistentAlerts, activeTab, selectedStatusFilter, selectedPoleFilter, selectedSeverityFilter, searchQuery]);

  // Reset page when filters change
  const filterKey = JSON.stringify([searchQuery, selectedPoleFilter, selectedSeverityFilter, selectedStatusFilter, activeTab, pageSize]);
  const [pagedKey, setPagedKey] = useState(filterKey);
  if (pagedKey !== filterKey) {
    setPagedKey(filterKey);
    setCurrentPage(1);
  }

  // Paginated alerts slice
  const totalCount = filteredAlerts.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const validCurrentPage = Math.min(currentPage, totalPages);

  const paginatedAlerts = useMemo(() => {
    const startIndex = (validCurrentPage - 1) * pageSize;
    return filteredAlerts.slice(startIndex, startIndex + pageSize);
  }, [filteredAlerts, validCurrentPage, pageSize]);

  // Calculate range label: e.g. "10 out of 100", "20 out of 100"
  const rangeDisplay = useMemo(() => {
    if (totalCount === 0) return '0 out of 0';
    const end = Math.min(validCurrentPage * pageSize, totalCount);
    return `${end} out of ${totalCount}`;
  }, [validCurrentPage, pageSize, totalCount]);

  // Multi-select handlers
  const handleToggleSelectAll = () => {
    const unresolvedOnPage = paginatedAlerts.filter(a => a.status !== 'RESOLVED');
    const allSelected = unresolvedOnPage.length > 0 && unresolvedOnPage.every(a => selectedAlertIds.has(a.id));

    const next = new Set(selectedAlertIds);
    if (allSelected) {
      unresolvedOnPage.forEach(a => next.delete(a.id));
    } else {
      unresolvedOnPage.forEach(a => next.add(a.id));
    }
    setSelectedAlertIds(next);
  };

  const handleToggleSelect = (id: number) => {
    const next = new Set(selectedAlertIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedAlertIds(next);
  };

  const handleResolveSelected = () => {
    const idsToResolve = Array.from(selectedAlertIds);
    if (idsToResolve.length === 0) return;
    if (onResolveSelected) {
      onResolveSelected(idsToResolve);
    } else {
      idsToResolve.forEach(id => onResolveAlert(id));
    }
    setSelectedAlertIds(new Set());
  };

  // Export the filtered alerts to CSV
  const handleExportCSV = () => {
    if (filteredAlerts.length === 0) return;

    const headers = ['ID', 'Node', 'Severity', 'Status', 'Assigned To', 'Notes', 'Alert Type', 'Title', 'Description', 'Trigger Value', 'Unit', 'Triggered At', 'Resolved At', 'Resolved By'];
    const rows = filteredAlerts.map((a) => [
      a.id,
      nodeLabel(a.pole_id),
      a.severity.toUpperCase(),
      a.status,
      a.assigned_to,
      a.notes,
      a.alert_type,
      a.title,
      a.description,
      a.trigger_value,
      a.unit,
      a.triggered_at,
      a.resolved_at,
      a.resolved_by
    ].map(csvCell));

    const blob = new Blob([[headers.join(','), ...rows.map((r) => r.join(','))].join('\n')], { type: 'text/csv;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = `niriksha_alerts_history_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(href);
  };

  const criticalCount = persistentAlerts.filter(a => a.severity === 'critical' && a.status !== 'RESOLVED').length;
  const warningCount = persistentAlerts.filter(a => a.severity === 'warning' && a.status !== 'RESOLVED').length;
  const resolvedCount = persistentAlerts.filter(a => a.status === 'RESOLVED').length;

  const unresolvedOnCurrentPageCount = paginatedAlerts.filter(a => a.status !== 'RESOLVED').length;
  const isAllPageSelected = unresolvedOnCurrentPageCount > 0 && paginatedAlerts.filter(a => a.status !== 'RESOLVED').every(a => selectedAlertIds.has(a.id));

  return (
    <div className="nk-stack">
      <AlertsStatusHeader
        unresolvedAlerts={unresolvedAlerts}
        liveHazardsCount={liveCount}
        audioMuted={audioMuted}
        onToggleMute={onToggleMute}
        databaseOk={databaseOk}
      />

      <AlertsKpiStrip
        criticalCount={criticalCount}
        warningCount={warningCount}
        liveCount={liveCount}
        resolvedCount={resolvedCount}
        databaseOk={databaseOk}
      />

      <LiveIncidentsCard hazards={hazards} onSelectPole={onSelectPole} />

      {databaseOk === false && (
        <Callout tone="warning" role="alert">
          The database is offline. Live hazards above still come from the sensors, but the incident log below cannot be read or updated until PostgreSQL is back.
        </Callout>
      )}

      <section className="nk-card nk-section" aria-label="Logged alerts" style={{ padding: '20px 24px', gap: '16px' }}>
        <div className="nk-section__head" style={{ borderBottom: '1px solid #f1f5f9', paddingBottom: '16px', gap: '14px' }}>
          <div role="tablist" aria-label="Logged alerts" className="nk-tabs">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'unresolved'}
              className={activeTab === 'unresolved' ? 'nk-tab nk-tab--active' : 'nk-tab'}
              onClick={() => setActiveTab('unresolved')}
            >
              <span>Open logged alerts</span>
              <span className={unresolvedAlerts.length > 0 ? 'nk-badge nk-badge--critical' : 'nk-badge nk-badge--neutral'}>{unresolvedAlerts.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'all'}
              className={activeTab === 'all' ? 'nk-tab nk-tab--active' : 'nk-tab'}
              onClick={() => setActiveTab('all')}
            >
              <span>Full alert log</span>
              <span className={'nk-badge nk-badge--neutral'}>{persistentAlerts.length}</span>
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {selectedAlertIds.size > 0 && (
              <Button variant="success" onClick={handleResolveSelected} icon={<CheckCheck size={15} aria-hidden="true" />}>
                Resolve selected ({selectedAlertIds.size})
              </Button>
            )}
            <Button onClick={handleExportCSV} disabled={filteredAlerts.length === 0} icon={<Download size={13} aria-hidden="true" />}>
              Export CSV ({filteredAlerts.length})
            </Button>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <AlertsFilterBar
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          selectedPoleFilter={selectedPoleFilter}
          setSelectedPoleFilter={setSelectedPoleFilter}
          selectedSeverityFilter={selectedSeverityFilter}
          setSelectedSeverityFilter={setSelectedSeverityFilter}
          selectedStatusFilter={selectedStatusFilter}
          setSelectedStatusFilter={setSelectedStatusFilter}
          activeTab={activeTab}
          pageSize={pageSize}
          setPageSize={setPageSize}
        />

        {/* Alerts Table */}
        <AlertsTable
          paginatedAlerts={paginatedAlerts}
          isAllPageSelected={isAllPageSelected}
          onToggleSelectAll={handleToggleSelectAll}
          unresolvedOnCurrentPageCount={unresolvedOnCurrentPageCount}
          selectedAlertIds={selectedAlertIds}
          onToggleSelect={handleToggleSelect}
          onSelectPole={onSelectPole}
          onAssignAlert={onAssignAlert}
          onUpdateAlertStatus={onUpdateAlertStatus}
          onResolveAlert={onResolveAlert}
          activeTab={activeTab}
          databaseOk={databaseOk}
        />

        {/* Pagination & Count Navigation Bar */}
        <AlertsPagination
          rangeDisplay={rangeDisplay}
          currentPage={validCurrentPage}
          totalPages={totalPages}
          onPageChange={setCurrentPage}
        />

      </section>
    </div>
  );
};
