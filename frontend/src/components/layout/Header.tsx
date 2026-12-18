import React, { useEffect, useRef, useState } from 'react';
import { Bell, AlertTriangle, CheckCircle2, ChevronRight, ChevronDown, Sparkles, Settings, LogOut, UserCog } from 'lucide-react';
import type { PersistentAlert } from '../../types/telemetry';
import { nodeLabel, useNodes } from '../../state/nodes';
import type { ActiveView } from '../../routes';
import { LIVE_HAZARDS_LABEL, LOGGED_ALERTS_LABEL } from '../../hooks/liveHazards';
import { colors } from '../../theme/tokens';
import { logout } from '../../api/auth';
import { initials, operatorName, useSession } from '../../state/session';
import { BannerMark, SkylineArt } from '../brand/BrandArt';

export interface HeaderProps {
  activeView?: ActiveView;
  /** PostgreSQL status from the backend; false means nothing is being stored */
  databaseOk?: boolean | null;
  /** Logged alerts that are not resolved yet. The bell, KPI and sidebar all count these. */
  openAlerts: PersistentAlert[];
  /** Live hazards from the latest readings, counted the same way as the dashboard banner */
  liveHazardCount?: number;
  onNavigateAlerts?: () => void;
  onNavigateSettings?: () => void;
  onNavigateAccount?: () => void;
  onOpenAi?: () => void;
}

const VIEW_TITLE: Record<ActiveView, string> = {
  dashboard: 'Dashboard',
  map: 'Live Sensor Map',
  fleet: 'Fleet Nodes',
  compare: 'Node Comparison',
  alerts: 'Alerts & Hazards',
  history: 'Telemetry History',
  reports: 'Reports & Audits',
  setup: 'Site Setup',
  settings: 'Settings',
  account: 'Account'
};

export const Header: React.FC<HeaderProps> = ({
  activeView = 'dashboard',
  databaseOk = null,
  openAlerts,
  liveHazardCount = 0,
  onNavigateAlerts,
  onNavigateSettings,
  onNavigateAccount,
  onOpenAi
}) => {
  const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
  const [userMenuOpen, setUserMenuOpen] = useState<boolean>(false);
  const { mode, user } = useSession();
  const name = operatorName();
  const alertsRef = useRef<HTMLDivElement>(null);
  const userRef = useRef<HTMLDivElement>(null);

  useNodes(); // alert rows are labelled by node number
  const newestFirst = [...openAlerts].sort((a, b) => Date.parse(b.triggered_at) - Date.parse(a.triggered_at));
  const title = VIEW_TITLE[activeView] || VIEW_TITLE.dashboard;

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (alertsRef.current && !alertsRef.current.contains(e.target as Node)) setDropdownOpen(false);
      if (userRef.current && !userRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDropdownOpen(false);
      setUserMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <header className="nk-topbar">
      <SkylineArt />
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', position: 'relative', zIndex: 1, minWidth: 0, flex: '1 1 auto', marginRight: '12px' }}>
        <BannerMark size={52} />
        <h1 style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</h1>
      </div>

      <div className="nk-topbar__actions" style={{ position: 'relative', zIndex: 1 }}>
          {onOpenAi && (
            <button
              type="button"
              className="nk-icon-btn nk-round-btn"
              onClick={onOpenAi}
              title="Open the assistant"
              aria-label="Open the assistant"
            >
              <Sparkles size={19} />
            </button>
          )}

          <div ref={alertsRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="nk-icon-btn nk-round-btn"
              onClick={() => setDropdownOpen(!dropdownOpen)}
              title={`${LOGGED_ALERTS_LABEL}: ${openAlerts.length}. ${LIVE_HAZARDS_LABEL}: ${liveHazardCount}`}
              aria-label={`${LOGGED_ALERTS_LABEL} (${openAlerts.length})`}
              aria-expanded={dropdownOpen}
              aria-haspopup="true"
            >
              <Bell size={19} />
              {openAlerts.length > 0 && (
                <span style={{ position: 'absolute', top: '-4px', right: '-4px', minWidth: '19px', height: '19px', padding: '0 5px', borderRadius: '9999px', backgroundColor: '#ef4444', color: '#ffffff', fontSize: '11px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: '2px solid #ffffff' }}>
                  {openAlerts.length}
                </span>
              )}
            </button>

        {dropdownOpen && (
          <div className="nk-card nk-alert-popover">
            <div className="nk-alert-popover__head">
              <strong>{LOGGED_ALERTS_LABEL}</strong>
              <span className="nk-muted">{databaseOk === false ? 'unavailable' : openAlerts.length}</span>
            </div>
            {liveHazardCount > 0 && (
              <div className="nk-badge nk-badge--critical" style={{ alignSelf: 'flex-start' }}>
                {LIVE_HAZARDS_LABEL}: {liveHazardCount}, see the dashboard
              </div>
            )}

            {databaseOk === false ? (
              <div className="nk-alert-popover__empty">
                <AlertTriangle size={16} aria-hidden="true" />
                Database offline: the alert log cannot be read
              </div>
            ) : openAlerts.length === 0 ? (
              <div className="nk-alert-popover__empty">
                <CheckCircle2 size={16} aria-hidden="true" />
                No open logged alerts
              </div>
            ) : (
              <ul>
                {newestFirst.map((alert) => (
                  <li key={alert.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setDropdownOpen(false);
                        onNavigateAlerts?.();
                      }}
                    >
                      <AlertTriangle size={15} color={alert.severity === 'critical' ? colors.critical : colors.warning} />
                      <span>
                        <b>{alert.title}</b>
                        <small>
                          {nodeLabel(alert.pole_id)}, {alert.severity}, {new Date(alert.triggered_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {onNavigateAlerts && (
              <button
                type="button"
                className="nk-link"
                onClick={() => {
                  setDropdownOpen(false);
                  onNavigateAlerts();
                }}
              >
                View all alerts <ChevronRight size={14} />
              </button>
            )}
          </div>
        )}
          </div>

          <div ref={userRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="nk-icon-btn"
              onClick={() => setUserMenuOpen(!userMenuOpen)}
              aria-expanded={userMenuOpen}
              aria-haspopup="true"
              aria-label={`${name} menu`}
              style={{ gap: '10px', padding: '3px 10px 3px 3px', borderRadius: '6px', border: '1px solid #e2e8f0', backgroundColor: '#ffffff', color: colors.ink }}
            >
              <span style={{ width: '28px', height: '28px', borderRadius: '4px', backgroundColor: colors.ink, color: '#ffffff', fontSize: '14px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                {initials(name)}
              </span>
              <span className="nk-topbar-meta" style={{ fontSize: '14px', fontWeight: 600, whiteSpace: 'nowrap' }}>{name}</span>
              <ChevronDown size={16} color={colors.textMuted} />
            </button>
            {userMenuOpen && (
              <div className="nk-card" style={{ position: 'absolute', right: 0, top: 'calc(100% + 10px)', width: '200px', padding: '6px', zIndex: 100, boxShadow: '0 12px 32px rgba(15,45,90,0.14)' }}>
                <div style={{ padding: '8px 10px', fontSize: '12px', color: colors.textMuted, borderBottom: `1px solid ${colors.border}` }}>
                  {user?.email || 'Sign-in is off'}
                </div>
                {onNavigateAccount && (
                  <button
                    type="button"
                    className="nk-icon-btn"
                    onClick={() => {
                      setUserMenuOpen(false);
                      onNavigateAccount();
                    }}
                    style={{ width: '100%', justifyContent: 'flex-start', gap: '8px', padding: '9px 10px', fontSize: '13px', color: colors.text, borderRadius: '8px' }}
                  >
                    <UserCog size={15} /> Manage
                  </button>
                )}
                {onNavigateSettings && (
                  <button
                    type="button"
                    className="nk-icon-btn"
                    onClick={() => {
                      setUserMenuOpen(false);
                      onNavigateSettings();
                    }}
                    style={{ width: '100%', justifyContent: 'flex-start', gap: '8px', padding: '9px 10px', fontSize: '13px', color: colors.text, borderRadius: '8px' }}
                  >
                    <Settings size={15} /> Settings
                  </button>
                )}
                {mode === 'cognito' && (
                  <button
                    type="button"
                    className="nk-icon-btn"
                    onClick={() => void logout()}
                    style={{ width: '100%', justifyContent: 'flex-start', gap: '8px', padding: '9px 10px', fontSize: '13px', color: colors.text, borderRadius: '8px' }}
                  >
                    <LogOut size={15} /> Sign out
                  </button>
                )}
              </div>
            )}
          </div>
      </div>
    </header>
  );
};
