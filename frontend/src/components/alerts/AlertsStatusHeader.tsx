import React from 'react';
import { Volume2, VolumeX, AlertTriangle, DatabaseZap } from 'lucide-react';
import type { PersistentAlert } from '../../types/telemetry';
import { LIVE_HAZARDS_LABEL, LOGGED_ALERTS_LABEL } from '../../hooks/liveHazards';
import { Badge, Button } from '../ui/primitives';

export interface AlertsStatusHeaderProps {
  unresolvedAlerts: PersistentAlert[];
  liveHazardsCount?: number;
  audioMuted: boolean;
  onToggleMute: () => void;
  /** False while PostgreSQL is down, so "all clear" can never be claimed then */
  databaseOk?: boolean | null;
}

export const AlertsStatusHeader: React.FC<AlertsStatusHeaderProps> = ({
  unresolvedAlerts,
  liveHazardsCount = 0,
  audioMuted,
  onToggleMute,
  databaseOk = true
}) => {
  const open = unresolvedAlerts.length;
  const dbDown = databaseOk === false;
  return (
    <div className="nk-card nk-toolbar" style={{ alignItems: 'center', padding: '12px 18px' }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
        <span style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>Incident status:</span>

        {liveHazardsCount > 0 && (
          <Badge tone="critical" icon={<AlertTriangle size={12} aria-hidden="true" />}>
            {LIVE_HAZARDS_LABEL}: {liveHazardsCount}
          </Badge>
        )}

        {dbDown ? (
          <Badge tone="warning" icon={<DatabaseZap size={12} aria-hidden="true" />} title="PostgreSQL is not connected, so logged alerts cannot be read or stored">
            Database offline: logged alerts unavailable
          </Badge>
        ) : (
          open > 0 && (
            <Badge tone="critical">
              {LOGGED_ALERTS_LABEL}: {open}
            </Badge>
          )
        )}

        {!dbDown && liveHazardsCount === 0 && open === 0 && <Badge tone="normal">No live hazards and no open logged alerts</Badge>}
      </div>

      <Button variant={audioMuted ? 'danger' : 'secondary'} onClick={onToggleMute} aria-pressed={audioMuted} icon={audioMuted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}>
        {audioMuted ? 'Alarm siren muted' : 'Alarm siren armed'}
      </Button>
    </div>
  );
};
