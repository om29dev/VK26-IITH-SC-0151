import React, { useState } from 'react';
import { ShieldCheck, Clock, ExternalLink, Check, UserPlus, Play } from 'lucide-react';
import type { AlertWorkflowStatus, PersistentAlert, PoleId } from '../../types/telemetry';
import { nodeLabel } from '../../state/nodes';
import { Badge, Button, type Tone } from '../ui/primitives';

export interface AlertsTableProps {
  paginatedAlerts: PersistentAlert[];
  isAllPageSelected: boolean;
  onToggleSelectAll: () => void;
  unresolvedOnCurrentPageCount: number;
  selectedAlertIds: Set<number>;
  onToggleSelect: (id: number) => void;
  onSelectPole: (poleId: PoleId) => void;
  onAssignAlert?: (id: number, assignedTo: string, notes?: string) => void;
  onUpdateAlertStatus?: (id: number, status: AlertWorkflowStatus, operator?: string, notes?: string) => void;
  onResolveAlert: (id: number) => void;
  activeTab: 'unresolved' | 'all';
  /** False while PostgreSQL is down: an empty list then means unknown, not resolved */
  databaseOk?: boolean | null;
}

const STATUS_TONE: Record<AlertWorkflowStatus, Tone> = {
  UNRESOLVED: 'critical',
  ASSIGNED: 'info',
  IN_PROGRESS: 'warning',
  RESOLVED: 'normal'
};

const STATUS_LABEL: Record<AlertWorkflowStatus, string> = {
  UNRESOLVED: 'Unresolved',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In progress',
  RESOLVED: 'Resolved'
};

const SEVERITY_TONE: Record<PersistentAlert['severity'], Tone> = {
  critical: 'critical',
  warning: 'warning',
  info: 'neutral'
};

export const AlertsTable: React.FC<AlertsTableProps> = ({
  paginatedAlerts,
  isAllPageSelected,
  onToggleSelectAll,
  unresolvedOnCurrentPageCount,
  selectedAlertIds,
  onToggleSelect,
  onSelectPole,
  onAssignAlert,
  onUpdateAlertStatus,
  onResolveAlert,
  activeTab,
  databaseOk = true
}) => {
  const [assigningId, setAssigningId] = useState<number | null>(null);
  const [assigneeInput, setAssigneeInput] = useState<string>('');

  const submitAssign = (id: number) => {
    const trimmed = assigneeInput.trim();
    if (!trimmed) return;
    onAssignAlert?.(id, trimmed);
    setAssigningId(null);
  };

  return (
    <div className="nk-table-wrap nk-table-frame">
      <table className="nk-table nk-table--compact">
        <thead>
          <tr>
            <th style={{ width: '40px', textAlign: 'center' }}>
              <input
                type="checkbox"
                checked={isAllPageSelected}
                onChange={onToggleSelectAll}
                disabled={unresolvedOnCurrentPageCount === 0}
                title="Select all open alerts on this page"
                aria-label="Select all open alerts on this page"
              />
            </th>
            <th>Status</th>
            <th>Severity</th>
            <th>Node</th>
            <th>Incident title and details</th>
            <th>Trigger value</th>
            <th>Triggered</th>
            <th>Assignment or resolution</th>
            <th style={{ textAlign: 'right' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {paginatedAlerts.length === 0 ? (
            <tr>
              <td colSpan={9} className="nk-table__empty">
                <ShieldCheck size={32} aria-hidden="true" />
                <strong>
                  {databaseOk === false
                    ? 'The alert log cannot be read while the database is offline.'
                    : activeTab === 'unresolved'
                      ? 'No open logged alerts.'
                      : 'No alerts match the selected filters.'}
                </strong>
                <span>Alerts are logged to PostgreSQL when telemetry crosses a hazard limit.</span>
              </td>
            </tr>
          ) : (
            paginatedAlerts.map((alert) => {
              const isOpen = alert.status !== 'RESOLVED';
              const isSelected = selectedAlertIds.has(alert.id);
              const status = STATUS_TONE[alert.status] ? alert.status : 'UNRESOLVED';

              const triggeredDate = alert.triggered_at ? new Date(alert.triggered_at) : null;
              const timeStr = triggeredDate ? triggeredDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Unknown';
              const dateStr = triggeredDate ? triggeredDate.toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';

              const rowClass = isSelected ? 'nk-row--selected' : isOpen ? (alert.severity === 'critical' ? 'nk-row--critical' : 'nk-row--open') : undefined;

              return (
                <tr key={alert.id} className={rowClass}>
                  <td style={{ textAlign: 'center' }}>
                    {isOpen ? (
                      <input type="checkbox" checked={isSelected} onChange={() => onToggleSelect(alert.id)} aria-label={`Select alert ${alert.id}`} />
                    ) : (
                      <span className="nk-muted" aria-hidden="true">-</span>
                    )}
                  </td>

                  <td>
                    <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
                  </td>

                  <td>
                    <Badge tone={SEVERITY_TONE[alert.severity] ?? 'neutral'}>{alert.severity.charAt(0).toUpperCase() + alert.severity.slice(1)}</Badge>
                  </td>

                  <td>
                    <button type="button" className="nk-chip-btn" onClick={() => onSelectPole(alert.pole_id)}>
                      {nodeLabel(alert.pole_id)}
                      <ExternalLink size={10} aria-hidden="true" />
                    </button>
                  </td>

                  <td style={{ maxWidth: '300px' }}>
                    <div className="nk-cell-title">{alert.title}</div>
                    <div className="nk-cell-sub">{alert.description}</div>
                  </td>

                  <td className="nk-cell-mono">
                    {alert.trigger_value !== null && alert.trigger_value !== undefined ? `${alert.trigger_value} ${alert.unit || ''}` : '-'}
                  </td>

                  <td style={{ whiteSpace: 'nowrap' }}>
                    <div className="nk-cell-title" style={{ display: 'flex', alignItems: 'center', gap: '4px', fontWeight: 500 }}>
                      <Clock size={12} aria-hidden="true" className="nk-muted" />
                      {timeStr}
                    </div>
                    <div className="nk-cell-sub">{dateStr}</div>
                  </td>

                  <td>
                    {alert.status === 'RESOLVED' ? (
                      <>
                        <div className="nk-cell-title" style={{ color: '#047857' }}>Resolved by {alert.resolved_by || 'Operator'}</div>
                        {alert.assigned_to && <div className="nk-cell-sub">Assignee: {alert.assigned_to}</div>}
                      </>
                    ) : alert.assigned_to ? (
                      <>
                        <div className="nk-cell-title" style={{ color: '#1d4ed8' }}>Assigned: {alert.assigned_to}</div>
                        {alert.notes && <div className="nk-cell-sub">{alert.notes}</div>}
                      </>
                    ) : (
                      <span className="nk-hazard-text" style={{ fontWeight: 600 }}>Unassigned</span>
                    )}
                  </td>

                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {isOpen ? (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        {assigningId === alert.id ? (
                          <>
                            <input
                              type="text"
                              className="nk-input"
                              value={assigneeInput}
                              onChange={(e) => setAssigneeInput(e.target.value)}
                              onKeyDown={(e) => e.key === 'Enter' && submitAssign(alert.id)}
                              placeholder="Responder"
                              aria-label="Responder"
                              style={{ width: '110px', height: '30px' }}
                            />
                            <Button disabled={!assigneeInput.trim()} onClick={() => submitAssign(alert.id)} className="nk-btn--sm">
                              Save
                            </Button>
                          </>
                        ) : (
                          onAssignAlert && (
                            <Button
                              className="nk-btn--sm"
                              onClick={() => {
                                setAssigneeInput(alert.assigned_to || '');
                                setAssigningId(alert.id);
                              }}
                              icon={<UserPlus size={12} aria-hidden="true" />}
                            >
                              Assign
                            </Button>
                          )
                        )}
                        {onUpdateAlertStatus && alert.status !== 'IN_PROGRESS' && (
                          <Button className="nk-btn--sm" onClick={() => onUpdateAlertStatus(alert.id, 'IN_PROGRESS')} icon={<Play size={11} aria-hidden="true" />}>
                            Track
                          </Button>
                        )}
                        <Button variant="success" className="nk-btn--sm" onClick={() => onResolveAlert(alert.id)} icon={<Check size={12} aria-hidden="true" />}>
                          Resolve
                        </Button>
                      </div>
                    ) : (
                      <span className="nk-muted" style={{ fontStyle: 'italic' }}>Archived</span>
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
};
