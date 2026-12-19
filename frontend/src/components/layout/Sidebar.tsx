import React, { useSyncExternalStore } from 'react';
import {
  Home,
  Radio,
  ArrowLeftRight,
  TriangleAlert,
  History,
  FileText,
  Settings,
  Map,
  Wrench,
  ChevronsLeft,
  ChevronsRight,
  RefreshCw
} from 'lucide-react';
import { Link } from 'react-router';
import type { PoleId } from '../../types/telemetry';
import { VIEW_PATH, type ActiveView } from '../../routes';
import { CampusArt, NirikshaShield } from '../brand/BrandArt';
import { OPERATOR } from '../../constants/operator';
import { colors } from '../../theme/tokens';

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

const NAV_ITEMS: Array<{ id: ActiveView; label: string; icon: React.ComponentType<{ size?: number; strokeWidth?: number }> }> = [
  { id: 'dashboard', label: 'Dashboard', icon: Home },
  { id: 'fleet', label: 'Fleet Nodes', icon: Radio },
  { id: 'map', label: 'Live Map', icon: Map },
  { id: 'compare', label: 'Node Comparison', icon: ArrowLeftRight },
  { id: 'alerts', label: 'Alerts', icon: TriangleAlert },
  { id: 'history', label: 'Telemetry History', icon: History },
  { id: 'reports', label: 'Reports', icon: FileText },
  { id: 'setup', label: 'Site Setup', icon: Wrench },
  { id: 'settings', label: 'Settings', icon: Settings }
];

/** Matches the narrow-window breakpoint in niriksha.css. */
const NARROW_QUERY = '(max-width: 900px)';

const subscribeNarrow = (onChange: () => void) => {
  const query = window.matchMedia?.(NARROW_QUERY);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
};
const isNarrow = () => window.matchMedia?.(NARROW_QUERY).matches ?? false;

const formatUpdated = (epochSeconds: number): string => {
  const d = new Date(epochSeconds * 1000);
  const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `${date}, ${time}`;
};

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
  const [refreshing, setRefreshing] = React.useState<boolean>(false);
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);
  const collapsed = userCollapsed || narrow;
  const alertCount = unresolvedAlertsCount;
  const offlineCount = offlinePoles.length;

  const live = !wsConnected
    ? { label: 'Backend Offline', dot: colors.critical, fg: '#be123c', title: 'The dashboard cannot reach the backend.' }
    : databaseOk === false
      ? { label: 'Database Offline', dot: colors.critical, fg: '#be123c', title: 'PostgreSQL is not connected: readings are not stored and the alert log cannot be read.' }
      : telemetryFlowing
        ? { label: 'Live System', dot: colors.normal, fg: '#15803d', title: undefined }
        : { label: 'Awaiting Telemetry', dot: colors.warning, fg: '#b45309', title: undefined };

  const handleRefresh = async () => {
    if (!onRefresh) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <aside className={`nk-sidebar${collapsed ? ' nk-sidebar--collapsed' : ''}`} aria-label="Primary navigation">
      {/* Brand */}
      <div
        className="nk-sidebar__brand"
        style={{
          display: 'flex',
          flexDirection: collapsed ? 'column' : 'row',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'space-between',
          gap: '10px'
        }}
      >
        <div className="nk-sidebar__brand-copy">
          <NirikshaShield size={collapsed ? 34 : 36} />
          {!collapsed && (
            <div style={{ minWidth: 0 }}>
              <div className="nk-sidebar__title">
                NIRIKSHA
              </div>
              <div className="nk-sidebar__subtitle">
                FIELD MONITORING
              </div>
            </div>
          )}
        </div>
        {!narrow && <button
          type="button"
          className="nk-icon-btn nk-sidebar__toggle"
          onClick={() => setCollapsed(!collapsed)}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          style={{
            flexShrink: 0,
            width: collapsed ? '32px' : '26px'
          }}
        >
          {collapsed ? <ChevronsRight size={15} /> : <ChevronsLeft size={15} />}
        </button>}
      </div>

      <div className="nk-sidebar__divider" />

      {/* Navigation */}
      <nav>
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const isActive = activeView === id;
          const badge = id === 'alerts' ? alertCount : id === 'fleet' ? offlineCount : 0;
          const badgeColor = id === 'alerts' ? '#ef4444' : '#f59e0b';
          return (
            <Link
              key={id}
              to={VIEW_PATH[id]}
              className={`nk-nav-item${isActive ? ' nk-nav-item--active' : ''}`}
              title={collapsed ? label : undefined}
              aria-label={collapsed ? label : undefined}
              aria-current={isActive ? 'page' : undefined}
            >
              <Icon size={21} strokeWidth={isActive ? 2.2 : 1.9} />
              {!collapsed && <span className="nk-sidebar__nav-label">{label}</span>}
              {badge > 0 && (
                <span
                  aria-label={id === 'alerts' ? `${badge} open logged alerts` : `${badge} nodes offline`}
                  title={id === 'fleet' ? `${badge} node(s) offline` : undefined}
                  style={{
                    position: collapsed ? 'absolute' : 'static',
                    top: '6px',
                    right: '14px',
                    minWidth: collapsed ? '16px' : '22px',
                    height: collapsed ? '16px' : '22px',
                    padding: collapsed ? '0 4px' : '0 6px',
                    borderRadius: '9999px',
                    backgroundColor: badgeColor,
                    color: '#ffffff',
                    fontSize: collapsed ? '10px' : '12px',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  {badge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {!collapsed && (OPERATOR.team || OPERATOR.institute) && (
        <div className="nk-sidebar__team-wrap">
          <div className="nk-sidebar__team">
            <div className="nk-sidebar__team-copy">
              <div className="nk-sidebar__team-name">{OPERATOR.team}</div>
              <div className="nk-sidebar__team-institute">{OPERATOR.institute}</div>
            </div>
            <CampusArt />
          </div>
        </div>
      )}

      <div
        className={`nk-sidebar__footer${collapsed ? ' nk-sidebar__footer--collapsed' : ''}`}
      >
        {collapsed ? (
          <span
            role="status"
            aria-label={live.label}
            title={`${live.label} - Last Updated: ${lastUpdated ? formatUpdated(lastUpdated) : 'No telemetry received'}`}
            className="nk-sidebar__status-dot"
            style={{ backgroundColor: live.dot, boxShadow: `0 0 0 3px ${live.dot}33` }}
          />
        ) : (
          <div className="nk-sidebar__live">
            <div className="nk-sidebar__live-row">
              <span
                role="status"
                title={live.title}
                className="nk-sidebar__live-label"
                style={{ color: live.fg }}
              >
                <span
                  aria-hidden="true"
                  className="nk-sidebar__status-dot"
                  style={{ backgroundColor: live.dot, boxShadow: `0 0 0 3px ${live.dot}33` }}
                />
                {live.label}
              </span>
              {onRefresh && (
                <button
                  type="button"
                  className="nk-icon-btn nk-sidebar__refresh"
                  onClick={handleRefresh}
                  title="Refresh data"
                  aria-label="Refresh data"
                >
                  <RefreshCw size={13} style={{ animation: refreshing ? 'nk-spin 0.8s linear infinite' : undefined }} />
                </button>
              )}
            </div>
            <div
              className="nk-sidebar__updated"
              title={`Last Updated: ${lastUpdated ? formatUpdated(lastUpdated) : 'No telemetry received'}`}
            >
              {lastUpdated ? `Updated ${formatUpdated(lastUpdated)}` : 'No telemetry received'}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
