import React, { useRef, useEffect } from 'react';
import { Search, Filter, X, RefreshCw, Download } from 'lucide-react';
import type { PoleId } from '../../types/telemetry';
import { PoleSelectDropdown } from '../ui/PoleSelectDropdown';
import { Button } from '../ui/primitives';

export type UprightFilter = 'all' | 'upright' | 'tilted';

export interface HistoryFilterBarProps {
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  poleFilter: PoleId | 'all';
  setPoleFilter: (p: PoleId | 'all') => void;
  uprightFilter: UprightFilter;
  setUprightFilter: (u: UprightFilter) => void;
  /** datetime-local values, in the browser's time zone; empty means open-ended */
  startAt: string;
  endAt: string;
  setStartAt: (v: string) => void;
  setEndAt: (v: string) => void;
  rangeError?: string | null;
  isFilterDropdownOpen: boolean;
  setIsFilterDropdownOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  onRefresh: () => void;
  onExport?: () => void;
  isLoading: boolean;
}

export const HistoryFilterBar: React.FC<HistoryFilterBarProps> = ({
  searchQuery,
  setSearchQuery,
  poleFilter,
  setPoleFilter,
  uprightFilter,
  setUprightFilter,
  startAt,
  endAt,
  setStartAt,
  setEndAt,
  rangeError,
  isFilterDropdownOpen,
  setIsFilterDropdownOpen,
  onRefresh,
  onExport,
  isLoading
}) => {
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isFilterDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) setIsFilterDropdownOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFilterDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isFilterDropdownOpen, setIsFilterDropdownOpen]);

  const activeFiltersCount = (poleFilter !== 'all' ? 1 : 0) + (uprightFilter !== 'all' ? 1 : 0);

  return (
    <div className="nk-card nk-toolbar" style={{ alignItems: 'flex-end' }}>
      <div className="nk-toolbar-group" style={{ flex: '1 1 300px' }}>
        <label className="nk-field" style={{ flex: '1 1 260px', maxWidth: '420px' }}>
          Search
          <span className="nk-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              placeholder="Sequence, node, status or source"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button type="button" className="nk-icon-btn" onClick={() => setSearchQuery('')} aria-label="Clear search">
                <X size={14} />
              </button>
            )}
          </span>
        </label>

        <label className="nk-field">
          From
          <input type="datetime-local" className="nk-input" value={startAt} max={endAt || undefined} onChange={(e) => setStartAt(e.target.value)} aria-invalid={Boolean(rangeError)} />
        </label>
        <label className="nk-field">
          To
          <input type="datetime-local" className="nk-input" value={endAt} min={startAt || undefined} onChange={(e) => setEndAt(e.target.value)} aria-invalid={Boolean(rangeError)} />
        </label>

        <div style={{ position: 'relative' }} ref={popoverRef}>
          <Button
            onClick={() => setIsFilterDropdownOpen((prev) => !prev)}
            aria-expanded={isFilterDropdownOpen}
            aria-haspopup="dialog"
            icon={<Filter size={14} aria-hidden="true" />}
          >
            Filter
            {activeFiltersCount > 0 && <span className="nk-badge nk-badge--info">{activeFiltersCount}</span>}
          </Button>

          {isFilterDropdownOpen && (
            <div className="nk-card nk-popover" role="dialog" aria-label="Filter telemetry">
              <div className="nk-section__head" style={{ borderBottom: '1px solid #f1f5f9', paddingBottom: '8px' }}>
                <strong style={{ fontSize: '13px' }}>Filter telemetry</strong>
                {activeFiltersCount > 0 && (
                  <button type="button" className="nk-link" onClick={() => { setPoleFilter('all'); setUprightFilter('all'); }}>
                    Reset all
                  </button>
                )}
              </div>

              <div className="nk-field">
                Node
                <PoleSelectDropdown
                  selectedPoleId={poleFilter}
                  onSelectPole={(id) => setPoleFilter(id)}
                  allowAllOption={true}
                  allOptionLabel="All nodes"
                  width="100%"
                  size="sm"
                />
              </div>

              <label className="nk-field">
                Tilt switch
                <select className="nk-input" value={uprightFilter} onChange={(e) => setUprightFilter(e.target.value as UprightFilter)}>
                  <option value="all">Any</option>
                  <option value="upright">Upright only</option>
                  <option value="tilted">Tilted only</option>
                </select>
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button variant="primary" onClick={() => setIsFilterDropdownOpen(false)}>
                  Done
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="nk-toolbar-group">
        {onExport && (
          <Button onClick={onExport} disabled={Boolean(rangeError)} title="Download every matching record as CSV" icon={<Download size={13} aria-hidden="true" />}>
            Export CSV
          </Button>
        )}
        <Button onClick={onRefresh} disabled={isLoading} title="Reload records from PostgreSQL" icon={<RefreshCw size={13} aria-hidden="true" style={{ animation: isLoading ? 'nk-spin 1s linear infinite' : 'none' }} />}>
          Refresh
        </Button>
      </div>

      {rangeError && (
        <p className="nk-form-error" role="alert" style={{ flexBasis: '100%', margin: 0 }}>
          {rangeError}
        </p>
      )}
    </div>
  );
};
