import React, { useState } from 'react';
import { MapPin, Layers, Maximize2 } from 'lucide-react';
import type { PoleId, PoleState, TelemetryPacket } from '../../../types/telemetry';
import { colors } from '../../../theme/tokens';
import type { PoleConditionInfo } from '../../../hooks/useNirikshaStatus';
import { useMapStatus } from '../../../hooks/useNodeConditions';
import { useNodes } from '../../../state/nodes';
import { NodeMap } from '../../map/NodeMap';

interface LiveSensorMapCardProps {
  latestByNode: Record<number, TelemetryPacket | null>;
  poleStateMap: Record<number, PoleState>;
  conditions: Record<number, PoleConditionInfo>;
  selectedPoleId: PoleId;
  onSelectPole: (id: PoleId) => void;
  live: boolean;
  onViewMap: () => void;
  onSetUpSite: () => void;
}

const toolButton: React.CSSProperties = {
  width: '34px',
  height: '34px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  color: colors.ink,
  borderRadius: '6px',
  border: `1px solid ${colors.border}`,
  backgroundColor: '#ffffff'
};

export const LiveSensorMapCard: React.FC<LiveSensorMapCardProps> = ({
  latestByNode,
  poleStateMap,
  conditions,
  selectedPoleId,
  onSelectPole,
  live,
  onViewMap,
  onSetUpSite
}) => {
  const nodes = useNodes();
  const [showLinks, setShowLinks] = useState<boolean>(true);
  const statusByPole = useMapStatus(conditions);
  const unplaced = nodes.filter((n) => !n.placed).length;

  return (
    <section className="nk-card" aria-label="Live sensor map" style={{ padding: '18px 18px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
        <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: 0, fontSize: '17px', fontWeight: 700, color: colors.ink }}>
          <MapPin size={20} fill={colors.ink} color="#ffffff" />
          Live Sensor Map
          <span style={{ padding: '2px 12px', borderRadius: '9999px', fontSize: '12.5px', fontWeight: 600, backgroundColor: live ? '#dcfce7' : colors.offlineSoft, color: live ? '#15803d' : colors.textMuted }}>
            {live ? 'Live' : 'No Data'}
          </span>
        </h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {unplaced > 0 && (
            <button type="button" className="nk-link" onClick={onSetUpSite}>
              {unplaced} not placed yet, open Site Setup
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowLinks(!showLinks)}
            title={showLinks ? 'Hide mesh links' : 'Show mesh links'}
            aria-label="Mesh links"
            aria-pressed={showLinks}
            style={{ ...toolButton, backgroundColor: showLinks ? colors.surfaceAlt : '#ffffff' }}
          >
            <Layers size={17} />
          </button>
          <button type="button" onClick={onViewMap} title="Open the full map" aria-label="Open the full map" style={toolButton}>
            <Maximize2 size={16} />
          </button>
        </div>
      </div>

      <div className="nk-dash-map">
        <NodeMap
          latestByNode={latestByNode}
          poleStateMap={poleStateMap}
          statusByPole={statusByPole}
          selectedPoleId={selectedPoleId}
          onSelectPole={onSelectPole}
          showMeshLinks={showLinks}
          compact
        />
      </div>
    </section>
  );
};
