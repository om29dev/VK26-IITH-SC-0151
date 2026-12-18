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
    ? { label: 'Backend Offline', dot: colors.critical, bg: 'rgba(225, 29, 72, 0.18)', fg: '#fecdd3', title: 'The dashboard cannot reach the backend.' }
    : databaseOk === false
      ? { label: 'Database Offline', dot: colors.critical, bg: 'rgba(225, 29, 72, 0.18)', fg: '#fecdd3', title: 'PostgreSQL is not connected: readings are not stored and the alert log cannot be read.' }
      : telemetryFlowing
        ? { label: 'Live System', dot: '#22c55e', bg: 'rgba(34, 197, 94, 0.18)', fg: '#bbf7d0', title: undefined }
        : { label: 'Awaiting Telemetry', dot: colors.warning, bg: 'rgba(245, 158, 11, 0.18)', fg: '#fde68a', title: undefined };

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
        style={{
          display: 'flex',
          flexDirection: collapsed ? 'column' : 'row',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'space-between',
          gap: collapsed ? '10px' : '10px',
          padding: collapsed ? '16px 0 12px' : '16px 14px 14px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <NirikshaShield size={collapsed ? 34 : 36} />
          {!collapsed && (
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '19px', fontWeight: 800, letterSpacing: '0.02em', lineHeight: 1.15, whiteSpace: 'nowrap' }}>
                NIRIKSHA
              </div>
              <div style={{ fontSize: '11px', fontWeight: 500, color: 'rgba(226, 236, 248, 0.85)', marginTop: '2px', whiteSpace: 'nowrap' }}>
                FIELD MONITORING
              </div>
            </div>
          )}
        </div>
        {!narrow && <button
          type="button"
          className="nk-icon-btn"
          onClick={() => setCollapsed(!collapsed)}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          style={{
            flexShrink: 0,
            width: collapsed ? '32px' : '26px',
            height: '24px',
            borderRadius: '8px',
            color: 'rgba(226, 236, 248, 0.7)',
            background: 'rgba(255, 255, 255, 0.06)'
          }}
        >
          {collapsed ? <ChevronsRight size={15} /> : <ChevronsLeft size={15} />}
        </button>}
      </div>

      <div style={{ height: '1px', margin: '0 18px 14px', background: 'linear-gradient(90deg, transparent, rgba(56, 189, 248, 0.35), transparent)' }} />

      {/* Navigation */}
      <nav style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden' }}>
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
              {!collapsed && <span style={{ flex: 1, whiteSpace: 'nowrap' }}>{label}</span>}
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
        <div style={{ padding: '12px 14px 0' }}>
          <div
            style={{
              padding: '14px 16px',
              borderRadius: '12px',
              background: 'linear-gradient(160deg, #1a3c63 0%, #12304f 100%)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              boxShadow: '0 8px 20px rgba(0, 0, 0, 0.25)'
            }}
          >
            <div style={{ padding: '14px 16px 4px' }}>
              <div style={{ fontSize: '15px', fontWeight: 700 }}>{OPERATOR.team}</div>
              <div style={{ fontSize: '12px', color: 'rgba(226, 236, 248, 0.8)', marginTop: '2px' }}>{OPERATOR.institute}</div>
            </div>
            <CampusArt />
          </div>
        </div>
      )}

      <div
        style={{
          padding: collapsed ? '12px 8px 16px' : '10px 14px 14px',
          marginTop: '6px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: collapsed ? 'center' : 'stretch',
          gap: '8px'
        }}
      >
        {collapsed ? (
          <span
            role="status"
            aria-label={live.label}
            title={`${live.label} - Last Updated: ${lastUpdated ? formatUpdated(lastUpdated) : 'No telemetry received'}`}
            style={{
              width: '12px',
              height: '12px',
              borderRadius: '50%',
              backgroundColor: live.dot,
              boxShadow: `0 0 0 3px ${live.dot}33`
            }}
          />
        ) : (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              background: 'rgba(255, 255, 255, 0.05)',
              border: '1px solid rgba(255, 255, 255, 0.09)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <span
                role="status"
                title={live.title}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '7px',
                  fontSize: '12px',
                  fontWeight: 600,
                  color: live.fg,
                  whiteSpace: 'nowrap'
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    backgroundColor: live.dot,
                    boxShadow: `0 0 0 3px ${live.dot}33`,
                    flexShrink: 0
                  }}
                />
                {live.label}
              </span>
              {onRefresh && (
                <button
                  type="button"
                  className="nk-icon-btn"
                  onClick={handleRefresh}
                  title="Refresh data"
                  aria-label="Refresh data"
                  style={{
                    width: '24px',
                    height: '24px',
                    borderRadius: '6px',
                    color: 'rgba(226, 236, 248, 0.78)',
                    background: 'rgba(255, 255, 255, 0.06)',
                    flexShrink: 0
                  }}
                >
                  <RefreshCw size={13} style={{ animation: refreshing ? 'nk-spin 0.8s linear infinite' : undefined }} />
                </button>
              )}
            </div>
            <div
              style={{
                fontSize: '11px',
                lineHeight: 1.35,
                color: 'rgba(203, 213, 225, 0.78)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis'
              }}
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
