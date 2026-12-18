import React, { useRef, useEffect } from 'react';
import { Search, Filter, Layers, X } from 'lucide-react';

export type FleetStatusFilter = 'all' | 'online' | 'down' | 'offline';

interface FleetFilterBarProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
  statusFilter: FleetStatusFilter;
  onStatusFilterChange: (status: FleetStatusFilter) => void;
  isFilterOpen: boolean;
  onToggleFilterOpen: () => void;
  onCloseFilter: () => void;
  showingCount: number;
  totalCount: number;
  onlineCount: number;
}

const STATUS_OPTIONS: { value: FleetStatusFilter; label: string }[] = [
  { value: 'all', label: 'All states' },
  { value: 'online', label: 'Online only' },
  { value: 'offline', label: 'Offline only' },
  { value: 'down', label: 'Tilted hazards' }
];

export const FleetFilterBar: React.FC<FleetFilterBarProps> = ({
  searchQuery,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  isFilterOpen,
  onToggleFilterOpen,
  onCloseFilter,
  showingCount,
  totalCount,
  onlineCount
}) => {
  const filterRef = useRef<HTMLDivElement>(null);
  const activeFiltersCount = statusFilter !== 'all' ? 1 : 0;

  useEffect(() => {
    if (!isFilterOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) onCloseFilter();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseFilter();
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isFilterOpen, onCloseFilter]);

  return (
    <div className="nk-fleet-toolbar">
      <label className="nk-fleet-search">
        <Search size={20} color="#334155" strokeWidth={2.2} />
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search by number, name, role or sensor"
          aria-label="Search nodes"
        />
        {searchQuery && (
          <button type="button" className="nk-fleet-search__clear" onClick={() => onSearchChange('')} aria-label="Clear search">
            <X size={16} />
          </button>
        )}
      </label>

      <div className="nk-fleet-filter" ref={filterRef}>
        <button
          type="button"
          className={`nk-fleet-pill-btn${activeFiltersCount > 0 ? ' is-active' : ''}`}
          onClick={onToggleFilterOpen}
          aria-haspopup="dialog"
          aria-expanded={isFilterOpen}
        >
          <Filter size={18} strokeWidth={2.2} />
          Filter
          {activeFiltersCount > 0 && <span className="nk-fleet-pill-btn__count">{activeFiltersCount}</span>}
        </button>

        {isFilterOpen && (
          <div className="nk-fleet-popover" role="dialog" aria-label="Filter nodes">
            <div className="nk-fleet-popover__head">
              <span>Filter Nodes</span>
              {statusFilter !== 'all' && (
                <button type="button" className="nk-fleet-popover__reset" onClick={() => onStatusFilterChange('all')}>
                  Reset
                </button>
              )}
            </div>
            <span className="nk-fleet-popover__label" id="nk-fleet-status-label">
              Node health state
            </span>
            <div className="nk-fleet-chips" role="group" aria-labelledby="nk-fleet-status-label">
              {STATUS_OPTIONS.map((opt) => (
                <button key={opt.value} type="button" aria-pressed={statusFilter === opt.value} onClick={() => onStatusFilterChange(opt.value)}>
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="nk-fleet-count" role="status" aria-live="polite">
        <Layers size={20} color="#1d4ed8" strokeWidth={2.2} />
        Showing {showingCount} of {totalCount} Nodes
        <i className={onlineCount > 0 ? 'is-live' : undefined} title={`${onlineCount} of ${totalCount} online`} />
      </div>
    </div>
  );
};
