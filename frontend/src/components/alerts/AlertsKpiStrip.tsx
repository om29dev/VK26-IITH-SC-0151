import React from 'react';
import { LIVE_HAZARDS_LABEL } from '../../hooks/liveHazards';
import { StatTile } from '../ui/primitives';

export interface AlertsKpiStripProps {
  criticalCount: number;
  warningCount: number;
  liveCount: number;
  resolvedCount: number;
  /** False while PostgreSQL is down: the logged counts are then unknown, not zero */
  databaseOk?: boolean | null;
}

export const AlertsKpiStrip: React.FC<AlertsKpiStripProps> = ({ criticalCount, warningCount, liveCount, resolvedCount, databaseOk = true }) => {
  const logged = (n: number) => (databaseOk === false ? 'Unavailable' : n);
  return (
    <div className="nk-stat-strip">
      <StatTile label="Critical logged alerts, open" value={logged(criticalCount)} hint="Need immediate action" tone={criticalCount > 0 ? 'critical' : 'neutral'} />
      <StatTile label="Warning logged alerts, open" value={logged(warningCount)} hint="Water, anomaly or heartbeat notices" tone={warningCount > 0 ? 'warning' : 'neutral'} />
      <StatTile label={LIVE_HAZARDS_LABEL} value={liveCount} hint="From the latest readings, logged or not" tone={liveCount > 0 ? 'info' : 'normal'} />
      <StatTile label="Resolved logged alerts" value={logged(resolvedCount)} hint={databaseOk === false ? 'Database offline' : 'Kept in the incident log'} tone="normal" />
    </div>
  );
};
