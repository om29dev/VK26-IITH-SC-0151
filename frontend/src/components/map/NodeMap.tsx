/**
 * The site map with its 3D node view. The dashboard and the Live Map both use
 * this, so clicking a node behaves the same on either page.
 */
import React, { Suspense, lazy, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PoleId, PoleState } from '../../types/telemetry';
import { useGeoNodes } from '../../constants/mapConfig';
import type { LatestByNode } from '../../hooks/useHazardDetection';
import { LeafletPoleMap, type PoleMapStatus } from './LeafletPoleMap';

// three.js only loads once a map is open, so no other page pays for it
const loadInspection = () => import('./inspection/PoleInspectionOverlay');
const PoleInspectionOverlay = lazy(loadInspection);

interface NodeMapProps {
  latestByNode: LatestByNode;
  poleStateMap: Record<number, PoleState>;
  statusByPole: Record<number, PoleMapStatus>;
  selectedPoleId: PoleId;
  onSelectPole: (id: PoleId) => void;
  showMeshLinks?: boolean;
  showCoverage?: boolean;
  showGrid?: boolean;
  compact?: boolean;
}

export const NodeMap: React.FC<NodeMapProps> = ({
  latestByNode,
  poleStateMap,
  statusByPole,
  selectedPoleId,
  onSelectPole,
  showMeshLinks = true,
  showCoverage = true,
  showGrid = false,
  compact = false
}) => {
  const nodes = useGeoNodes();
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const [inspecting, setInspecting] = useState<boolean>(false);

  useEffect(() => {
    // Warm the 3D chunk in idle time so the first click opens without a pause
    const id = window.setTimeout(() => void loadInspection().catch(() => undefined), 1500);
    return () => window.clearTimeout(id);
  }, []);

  return (
    <>
      <LeafletPoleMap
        poles={nodes}
        statusByPole={statusByPole}
        selectedPoleId={selectedPoleId}
        onSelectPole={onSelectPole}
        showMeshLinks={showMeshLinks}
        showCoverage={showCoverage}
        showGrid={showGrid}
        compact={compact}
        inspectingPoleId={inspecting ? selectedPoleId : null}
        onInspectPole={(id) => {
          onSelectPole(id);
          // The view fills the window, so it opens from the window centre
          setOrigin(null);
          setInspecting(true);
        }}
      />

      {inspecting &&
        nodes.length > 0 &&
        createPortal(
          <Suspense fallback={<div className="nk-pole3d-loading" role="status">Loading 3D view</div>}>
            <PoleInspectionOverlay
              poleId={selectedPoleId}
              origin={origin}
              poles={nodes}
              packets={latestByNode}
              poleStateMap={poleStateMap}
              statusByPole={statusByPole}
              onSwitchPole={onSelectPole}
              onClose={() => setInspecting(false)}
            />
          </Suspense>,
          document.body
        )}
    </>
  );
};
