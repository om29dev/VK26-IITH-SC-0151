import React, { useState, useEffect, useCallback } from 'react';
import type { TelemetryPacket, PoleId } from '../../types/telemetry';
import { apiJson } from '../../api/client';
import { localInputToIso, rangeProblem, telemetryExportUrl, telemetryFilterQuery } from '../../api/telemetry';
import { fromWire, isTelemetry } from '../../utils/wire';
import { useNodes } from '../../state/nodes';
import { HistoryFilterBar, type UprightFilter } from '../history/HistoryFilterBar';
import { HistoryTable, type SortColumn, type SortDirection } from '../history/HistoryTable';
import { HistoryPagination } from '../history/HistoryPagination';
import { HistoryPacketModal } from '../history/HistoryPacketModal';
import { Callout } from '../ui/primitives';

/** Typing pauses this long before the server is asked again. */
const SEARCH_DEBOUNCE_MS = 300;

interface HistoryPage {
  data?: unknown[];
  total?: number;
}

/** Telemetry log. Search, sort, date range and paging all run in SQL on the server. */
export const HistoryView: React.FC = () => {
  useNodes(); // rows are labelled by node number
  const [records, setRecords] = useState<TelemetryPacket[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedQuery, setDebouncedQuery] = useState<string>('');
  const [poleFilter, setPoleFilter] = useState<PoleId | 'all'>('all');
  const [uprightFilter, setUprightFilter] = useState<UprightFilter>('all');
  const [startAt, setStartAt] = useState<string>('');
  const [endAt, setEndAt] = useState<string>('');
  const [isFilterDropdownOpen, setIsFilterDropdownOpen] = useState<boolean>(false);
  const [selectedPacketModal, setSelectedPacketModal] = useState<TelemetryPacket | null>(null);

  const [sortColumn, setSortColumn] = useState<SortColumn>('seq');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

  const rangeError = rangeProblem(startAt, endAt);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchQuery.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  // Any change to what is asked for starts again from the first page
  const filterKey = JSON.stringify([debouncedQuery, poleFilter, uprightFilter, startAt, endAt, sortColumn, sortDirection, pageSize]);
  const [pagedKey, setPagedKey] = useState(filterKey);
  if (pagedKey !== filterKey) {
    setPagedKey(filterKey);
    setCurrentPage(1);
  }

  const filter = {
    poleId: poleFilter,
    upright: uprightFilter,
    q: debouncedQuery,
    start: localInputToIso(startAt),
    end: localInputToIso(endAt)
  };

  const fetchHistory = useCallback(async () => {
    if (rangeError) return;
    setIsLoading(true);
    try {
      const json = await apiJson<HistoryPage>('/api/telemetry/history', {
        query: {
          limit: pageSize,
          offset: (currentPage - 1) * pageSize,
          sort_by: sortColumn,
          sort_dir: sortDirection,
          ...telemetryFilterQuery({ poleId: poleFilter, upright: uprightFilter, q: debouncedQuery, start: localInputToIso(startAt), end: localInputToIso(endAt) })
        }
      });
      const rows = Array.isArray(json.data) ? json.data.filter(isTelemetry) : [];
      setRecords(rows.map((doc) => ({ ...fromWire(doc), wire: doc })));
      setTotalCount(typeof json.total === 'number' ? json.total : rows.length);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'The telemetry log could not be loaded.');
    } finally {
      setIsLoading(false);
    }
  }, [currentPage, pageSize, poleFilter, uprightFilter, debouncedQuery, startAt, endAt, sortColumn, sortDirection, rangeError]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- shows the loading row while the page is fetched
    fetchHistory();
  }, [fetchHistory]);

  const handleSort = (column: SortColumn) => {
    if (sortColumn === column) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortColumn(column);
      setSortDirection(column === 'seq' ? 'desc' : 'asc');
    }
  };

  const handleExport = () => {
    window.open(telemetryExportUrl(filter), '_blank', 'noopener');
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const pagination = (variant: 'top' | 'bottom') => (
    <HistoryPagination
      currentPage={currentPage}
      totalPages={totalPages}
      totalCount={totalCount}
      pageSize={pageSize}
      onPageChange={setCurrentPage}
      onPageSizeChange={setPageSize}
      isLoading={isLoading}
      variant={variant}
    />
  );

  return (
    <div className="nk-stack" style={{ gap: '16px' }}>
      <HistoryFilterBar
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        poleFilter={poleFilter}
        setPoleFilter={setPoleFilter}
        uprightFilter={uprightFilter}
        setUprightFilter={setUprightFilter}
        startAt={startAt}
        endAt={endAt}
        setStartAt={setStartAt}
        setEndAt={setEndAt}
        rangeError={rangeError}
        isFilterDropdownOpen={isFilterDropdownOpen}
        setIsFilterDropdownOpen={setIsFilterDropdownOpen}
        onRefresh={fetchHistory}
        onExport={handleExport}
        isLoading={isLoading}
      />

      {loadError && (
        <Callout tone="warning" role="alert">
          {loadError}
        </Callout>
      )}

      <div className="nk-card" style={{ overflow: 'hidden' }}>
        {pagination('top')}
        <HistoryTable
          records={records}
          isLoading={isLoading}
          searchQuery={debouncedQuery}
          sortColumn={sortColumn}
          sortDirection={sortDirection}
          onSort={handleSort}
          onInspect={setSelectedPacketModal}
        />
        {pagination('bottom')}
      </div>

      <HistoryPacketModal packet={selectedPacketModal} onClose={() => setSelectedPacketModal(null)} />
    </div>
  );
};
