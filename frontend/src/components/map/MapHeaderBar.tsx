import React from 'react';
import { Radio, Grid3x3, Grid2x2, ArrowLeft } from 'lucide-react';
import type { PoleId, PoleState } from '../../types/telemetry';
import { PoleSelectDropdown } from '../ui/PoleSelectDropdown';

interface MapHeaderBarProps {
  selectedPoleId?: PoleId;
  onSelectPoleId?: (poleId: PoleId) => void;
  poleStateMap?: Record<number, PoleState>;
  showMeshLinks: boolean;
  onToggleMeshLinks: () => void;
  showCoverage: boolean;
  onToggleCoverage: () => void;
  showGrid: boolean;
  onToggleGrid: () => void;
  onBack: () => void;
}

const pill = (active: boolean): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  padding: '9px 18px',
  borderRadius: '9999px',
  fontSize: '14px',
  fontWeight: 600,
  border: `1.5px solid ${active ? '#2563eb' : '#cbd8ea'}`,
  backgroundColor: active ? '#ffffff' : '#f8fafc',
  color: active ? '#1d4ed8' : '#64748b',
  boxShadow: active ? '0 2px 8px rgba(37, 99, 235, 0.12)' : 'none',
  cursor: 'pointer'
});

export const MapHeaderBar: React.FC<MapHeaderBarProps> = ({
  selectedPoleId,
  onSelectPoleId,
  poleStateMap,
  showMeshLinks,
  onToggleMeshLinks,
  showCoverage,
  onToggleCoverage,
  showGrid,
  onToggleGrid,
  onBack
}) => {
  return (
    <div
      style={{
        backgroundColor: '#ffffff',
        border: '1px solid #e2e8f0', boxShadow: '0 6px 24px rgba(15, 45, 90, 0.06), 0 1px 2px rgba(15, 45, 90, 0.04)',
        borderRadius: '8px',
        padding: '14px 20px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '12px'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
        <button type="button" onClick={onBack} style={pill(true)}>
          <ArrowLeft style={{ width: '16px', height: '16px' }} />
          Back to Dashboard
        </button>
        {selectedPoleId && onSelectPoleId ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '14px', fontWeight: '700', color: '#0f172a' }}>
              Inspect node
            </span>
            <PoleSelectDropdown
              selectedPoleId={selectedPoleId}
              onSelectPole={onSelectPoleId}
              poleStateMap={poleStateMap}
              width="220px"
              size="sm"
            />
          </div>
        ) : <div />}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>

        <button
          onClick={onToggleMeshLinks}
          aria-pressed={showMeshLinks}
          style={pill(showMeshLinks)}
        >
          <Radio style={{ width: '16px', height: '16px' }} />
          Mesh links
        </button>

        <button
          onClick={onToggleCoverage}
          aria-pressed={showCoverage}
          style={pill(showCoverage)}
        >
          <Grid3x3 style={{ width: '16px', height: '16px' }} />
          Coverage
        </button>

        <button
          onClick={onToggleGrid}
          aria-pressed={showGrid}
          style={pill(showGrid)}
        >
          <Grid2x2 style={{ width: '16px', height: '16px' }} />
          Grid
        </button>
      </div>
    </div>
  );
};
