import React, { useState } from 'react';
import { MapPin } from 'lucide-react';
import type { PoleId, PoleState, WebSocketFloodForecast } from '../../types/telemetry';
import { useGeoNodes } from '../../constants/mapConfig';
import { useNodes } from '../../state/nodes';
import { OFFLINE_STATE, type LatestByNode } from '../../hooks/useHazardDetection';
import { useMapStatus, useNodeConditions } from '../../hooks/useNodeConditions';
import { useSiteThresholds } from '../../hooks/useNirikshaStatus';
import { CONDITION_STYLE } from '../../theme/tokens';
import { MapHeaderBar } from '../map/MapHeaderBar';
import { MapNodeDetails } from '../map/MapNodeDetails';
import { NodeChips } from '../map/NodeChips';
import { NodeMap } from '../map/NodeMap';

interface LiveMapViewProps {
  latestByNode: LatestByNode;
  poleStateMap: Record<number, PoleState>;
  forecastByPole: Partial<Record<number, WebSocketFloodForecast>>;
  selectedPoleId: PoleId;
  onSelectPole: (poleId: PoleId) => void;
  onBack: () => void;
  onViewDetails: (poleId: PoleId) => void;
  onSetUpSite: () => void;
  /** Warning that must stay visible while the map covers the rest of the app */
  notice?: React.ReactNode;
}

/** The map filling the whole window. Clicking a node opens its 3D view. */
export const LiveMapView: React.FC<LiveMapViewProps> = ({
  latestByNode,
  poleStateMap,
  forecastByPole,
  selectedPoleId,
  onSelectPole,
  onBack,
  onViewDetails,
  onSetUpSite,
  notice
}) => {
  const nodes = useNodes();
  const placed = useGeoNodes();
  const thresholds = useSiteThresholds();
  const [showCoverage, setShowCoverage] = useState<boolean>(true);
  const [showMeshLinks, setShowMeshLinks] = useState<boolean>(true);
  const [showGrid, setShowGrid] = useState<boolean>(false);

  const conditions = useNodeConditions(nodes.map((n) => n.uid), latestByNode, poleStateMap, forecastByPole, thresholds);
  const statusByPole = useMapStatus(conditions);
  const selected = placed.find((p) => p.id === selectedPoleId) ?? placed[0];
  const condition = selected ? conditions[selected.id] : undefined;
  const style = condition ? CONDITION_STYLE[condition.condition] : CONDITION_STYLE.offline;

  return (
    <main className="nk-fullmap">
      <MapHeaderBar
        onBack={onBack}
        selectedPoleId={selected?.id}
        onSelectPoleId={onSelectPole}
        poleStateMap={poleStateMap}
        showMeshLinks={showMeshLinks}
        onToggleMeshLinks={() => setShowMeshLinks(!showMeshLinks)}
        showCoverage={showCoverage}
        onToggleCoverage={() => setShowCoverage(!showCoverage)}
        showGrid={showGrid}
        onToggleGrid={() => setShowGrid(!showGrid)}
      />

      {notice}

      {placed.length === 0 && (
        <div className="nk-card nk-notice" role="status">
          <MapPin size={18} />
          No node has been placed on the map yet.
          <button type="button" className="nk-link" onClick={onSetUpSite}>Open Site Setup</button>
        </div>
      )}

      <div className={selected ? 'nk-fullmap__body' : 'nk-fullmap__body nk-fullmap__body--wide'}>
        <div className="nk-card nk-map-frame">
          <NodeMap
            latestByNode={latestByNode}
            poleStateMap={poleStateMap}
            statusByPole={statusByPole}
            selectedPoleId={selected?.id ?? 0}
            onSelectPole={onSelectPole}
            showMeshLinks={showMeshLinks}
            showCoverage={showCoverage}
            showGrid={showGrid}
          />
        </div>

        {selected && (
          <div className="nk-fullmap__side">
            <NodeChips
              nodes={nodes.filter((n) => n.placed && n.network === selected.network)}
              conditions={conditions}
              selectedPoleId={selected.id}
              onSelectPole={onSelectPole}
            />
            <MapNodeDetails
              selectedPole={selected}
              selectedPacket={latestByNode[selected.id] ?? null}
              poleState={poleStateMap[selected.id] ?? OFFLINE_STATE}
              statusInfo={{ label: condition?.reasons[0] ?? style.label, color: style.color, bg: style.soft, border: style.color }}
              onSelectPole={onViewDetails}
            />
          </div>
        )}
      </div>
    </main>
  );
};
