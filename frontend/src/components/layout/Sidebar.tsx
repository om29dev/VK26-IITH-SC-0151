import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ChevronsLeft, ChevronsRight, RefreshCw, Search } from 'lucide-react';
import { Link } from 'react-router';
import type { PoleId } from '../../types/telemetry';
import { VIEW_PATH, type ActiveView } from '../../routes';
import { CampusArt, NirikshaShield } from '../brand/BrandArt';
import { OPERATOR } from '../../constants/operator';
import { CommandPalette } from './CommandPalette';
import { NAV_SECTIONS } from './navSections';

export type { ActiveView };

interface SidebarProps {
  activeView: ActiveView;
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  offlinePoles: PoleId[];
  /** Open logged alerts, the same figure as the header bell */
  unresolvedAlertsCount?: number;
  wsConnected?: boolean;
  databaseOk?: boolean | null;
  telemetryFlowing?: boolean;
  lastUpdated?: number | null;
  onRefresh?: () => void;
}

/** Matches the narrow-window breakpoint in niriksha.css. */
const NARROW_QUERY = '(max-width: 900px)';

const subscribeNarrow = (onChange: () => void) => {
  const query = window.matchMedia?.(NARROW_QUERY);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
};
const isNarrow = () => window.matchMedia?.(NARROW_QUERY).matches ?? false;

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

const formatUpdated = (epochSeconds: number): string => {
  const d = new Date(epochSeconds * 1000);
  const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `${date}, ${time}`;
};

type Tone = 'ok' | 'warn' | 'bad';

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  collapsed: userCollapsed,
  setCollapsed,
  offlinePoles,
  unresolvedAlertsCount = 0,
  wsConnected = true,
  databaseOk = null,
  telemetryFlowing = false,
  lastUpdated = null,
  onRefresh
}) => {
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);
  const collapsed = userCollapsed || narrow;

  const live: { label: string; tone: Tone; title?: string } = !wsConnected
    ? { label: 'Backend Offline', tone: 'bad', title: 'The dashboard cannot reach the backend.' }
    : databaseOk === false
      ? { label: 'Database Offline', tone: 'bad', title: 'PostgreSQL is not connected: readings are not stored and the alert log cannot be read.' }
      : telemetryFlowing
        ? { label: 'Live System', tone: 'ok' }
        : { label: 'Awaiting Telemetry', tone: 'warn' };
  const updatedText = lastUpdated ? `Updated ${formatUpdated(lastUpdated)}` : 'No telemetry received';

  // Ctrl K (Cmd K on a Mac) opens the page search from anywhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleRefresh = async () => {
    if (!onRefresh) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const badgeFor = (id: ActiveView): { count: number; tone: Tone; label: string } | null => {
    if (id === 'alerts' && unresolvedAlertsCount > 0) {
      return { count: unresolvedAlertsCount, tone: 'bad', label: `${unresolvedAlertsCount} open logged alerts` };
    }
    if (id === 'fleet' && offlinePoles.length > 0) {
      return { count: offlinePoles.length, tone: 'warn', label: `${offlinePoles.length} nodes offline` };
    }
    return null;
  };

  return (
    <aside className={`nk-sidebar${collapsed ? ' nk-sidebar--collapsed' : ''}`} aria-label="Primary navigation">
      <div className="nk-sb-brand">
        <NirikshaShield size={collapsed ? 32 : 34} />
        {!collapsed && (
          <div className="nk-sb-brand__text">
            <div className="nk-sb-brand__name">NIRIKSHA</div>
            <div className="nk-sb-brand__sub">FIELD MONITORING</div>
          </div>
        )}
        {!narrow && (
          <button
            type="button"
            className="nk-sb-collapse"
            onClick={() => setCollapsed(!collapsed)}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronsRight size={16} strokeWidth={1.75} /> : <ChevronsLeft size={16} strokeWidth={1.75} />}
          </button>
        )}
      </div>

      <button
        type="button"
        className="nk-sb-search"
        onClick={() => setPaletteOpen(true)}
        title={collapsed ? `Search pages (${IS_MAC ? 'Cmd' : 'Ctrl'} K)` : undefined}
        aria-label="Search pages"
        aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
      >
        <Search size={16} strokeWidth={1.75} aria-hidden="true" />
        {!collapsed && (
          <>
            <span className="nk-sb-search__text">Search</span>
            <span className="nk-sb-keys" aria-hidden="true">
              <kbd>{IS_MAC ? 'Cmd' : 'Ctrl'}</kbd>
              <kbd>K</kbd>
            </span>
          </>
        )}
      </button>

      <nav className="nk-sb-nav">
        {NAV_SECTIONS.map((section) => (
          <div key={section.title} className="nk-sb-section">
            {collapsed ? (
              <div className="nk-sb-rule" aria-hidden="true" />
            ) : (
              <div className="nk-sb-label">{section.title}</div>
            )}
            {section.items.map(({ id, label, icon: Icon }) => {
              const isActive = activeView === id;
              const badge = badgeFor(id);
              return (
                <Link
                  key={id}
                  to={VIEW_PATH[id]}
                  className={`nk-nav-item${isActive ? ' nk-nav-item--active' : ''}`}
                  title={collapsed ? (badge ? `${label}: ${badge.label}` : label) : undefined}
                  aria-label={collapsed ? label : undefined}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <span className="nk-sb-icon">
                    <Icon size={18} strokeWidth={isActive ? 2 : 1.75} />
                  </span>
                  {!collapsed && <span className="nk-sb-text">{label}</span>}
                  {badge && (
                    <span
                      className={`nk-sb-badge nk-sb-badge--${badge.tone}${collapsed ? ' nk-sb-badge--dot' : ''}`}
                      aria-label={badge.label}
                    >
                      {collapsed ? '' : badge.count}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      {!collapsed && (OPERATOR.team || OPERATOR.institute) && (
        <div className="nk-sb-operator">
          <div className="nk-sb-operator__text">
            <div className="nk-sb-operator__team">{OPERATOR.team}</div>
            <div className="nk-sb-operator__institute">{OPERATOR.institute}</div>
          </div>
          <CampusArt />
        </div>
      )}

      <div className="nk-sb-foot">
        {collapsed ? (
          <span
            role="status"
            aria-label={live.label}
            title={`${live.label} - ${updatedText}`}
            className={`nk-sb-dot nk-sb-dot--${live.tone}`}
          />
        ) : (
          <div className="nk-sb-status">
            <div className="nk-sb-status__row">
              <span role="status" title={live.title} className={`nk-sb-status__label nk-sb-status__label--${live.tone}`}>
                <span aria-hidden="true" className={`nk-sb-dot nk-sb-dot--${live.tone}`} />
                {live.label}
              </span>
              {onRefresh && (
                <button type="button" className="nk-sb-refresh" onClick={handleRefresh} title="Refresh data" aria-label="Refresh data">
                  <RefreshCw size={14} strokeWidth={1.75} className={refreshing ? 'nk-spin' : undefined} />
                </button>
              )}
            </div>
            <div className="nk-sb-status__time" title={updatedText}>
              {updatedText}
            </div>
          </div>
        )}
      </div>

      {paletteOpen && (
        <CommandPalette onClose={() => setPaletteOpen(false)} sections={NAV_SECTIONS} activeView={activeView} />
      )}
    </aside>
  );
};
