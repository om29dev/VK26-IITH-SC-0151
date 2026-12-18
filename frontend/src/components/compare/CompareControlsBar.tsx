import React from 'react';
import { ArrowLeftRight } from 'lucide-react';
import type { PoleId, TimeRangeOption, PoleState } from '../../types/telemetry';
import { PoleSelectDropdown } from '../ui/PoleSelectDropdown';
import { SegmentedControl } from '../ui/primitives';

interface CompareControlsBarProps {
  poleA: PoleId;
  poleB: PoleId;
  onSelectPoleA: (id: PoleId) => void;
  onSelectPoleB: (id: PoleId) => void;
  onSwapPoles: () => void;
  timeRange: TimeRangeOption;
  onTimeRangeChange: (range: TimeRangeOption) => void;
  poleStateMap: Record<number, PoleState>;
}

export const CompareControlsBar: React.FC<CompareControlsBarProps> = ({
  poleA,
  poleB,
  onSelectPoleA,
  onSelectPoleB,
  onSwapPoles,
  timeRange,
  onTimeRangeChange,
  poleStateMap
}) => (
  <div className="nk-card nk-toolbar">
    <div className="nk-toolbar-group">
      <PoleSelectDropdown label="First node" selectedPoleId={poleA} onSelectPole={onSelectPoleA} poleStateMap={poleStateMap} width="220px" size="sm" />
      <button type="button" className="nk-btn-secondary" onClick={onSwapPoles} title="Swap the two nodes">
        <ArrowLeftRight size={14} /> Swap
      </button>
      <PoleSelectDropdown label="Second node" selectedPoleId={poleB} onSelectPole={onSelectPoleB} poleStateMap={poleStateMap} width="220px" size="sm" accentColor="#ea580c" />
    </div>
    <SegmentedControl<TimeRangeOption>
      ariaLabel="Time range"
      value={timeRange}
      onChange={onTimeRangeChange}
      options={[
        { value: 'realtime', label: 'Live' },
        { value: '1h', label: '1h' },
        { value: '6h', label: '6h' },
        { value: '24h', label: '24h' }
      ]}
    />
  </div>
);
