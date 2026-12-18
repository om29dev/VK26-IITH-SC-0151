import React from 'react';
import type { PoleId } from '../../types/telemetry';
import type { PoleConditionInfo } from '../../hooks/useNirikshaStatus';
import type { NodeInfo } from '../../state/nodes';
import { CONDITION_STYLE, colors } from '../../theme/tokens';

interface NodeChipsProps {
  nodes: NodeInfo[];
  conditions: Record<number, PoleConditionInfo>;
  selectedPoleId: PoleId;
  onSelectPole: (id: PoleId) => void;
}

/** One button per node, with its condition. Shared by the dashboard map card and the full map. */
export const NodeChips: React.FC<NodeChipsProps> = ({ nodes, conditions, selectedPoleId, onSelectPole }) => (
  <div className="nk-node-chips">
    {nodes.map((node) => {
      const info = conditions[node.uid];
      const style = CONDITION_STYLE[info.condition];
      const detail = info.condition === 'offline' ? 'Offline' : info.depthCm !== null ? `${info.depthCm.toFixed(1)} cm` : style.label;
      return (
        <button
          key={node.uid}
          type="button"
          className="nk-node-chip"
          onClick={() => onSelectPole(node.uid)}
          aria-pressed={selectedPoleId === node.uid}
          aria-label={`Node ${node.number}: ${style.label}, ${detail}`}
          style={selectedPoleId === node.uid ? { borderColor: style.color } : undefined}
        >
          <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: style.color, flexShrink: 0 }} />
          <span style={{ fontWeight: 700, color: colors.ink }}>Node {node.number}</span>
          <span style={{ fontSize: '12px', fontWeight: 600, color: colors.textMuted }}>{detail}</span>
        </button>
      );
    })}
  </div>
);
