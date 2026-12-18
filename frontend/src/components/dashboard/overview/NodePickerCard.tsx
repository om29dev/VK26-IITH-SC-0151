import React, { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { PoleId } from '../../../types/telemetry';
import type { PoleConditionInfo } from '../../../hooks/useNirikshaStatus';
import { nodeTitle, roleLabel, type NodeInfo } from '../../../state/nodes';
import { CONDITION_STYLE, colors } from '../../../theme/tokens';

interface NodePickerCardProps {
  nodes: NodeInfo[];
  conditions: Record<number, PoleConditionInfo>;
  addresses: Record<number, string>;
  selectedPoleId: PoleId;
  onSelectPole: (id: PoleId) => void;
}

/** Searchable node list, so any node stays findable however large the site grows. */
export const NodePickerCard: React.FC<NodePickerCardProps> = ({ nodes, conditions, addresses, selectedPoleId, onSelectPole }) => {
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = nodes.filter((n) => {
    const text = `node ${n.number} ${n.name} ${roleLabel(n)} ${addresses[n.uid] ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });

  // A node picked on the map may be out of view in the list. Scrolls the list only, never the page.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !row) return;
    const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (offset < 0 || offset + row.offsetHeight > list.clientHeight) list.scrollTop += offset;
  }, [selectedPoleId]);

  return (
    <section className="nk-picker" aria-label="Select a node">
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 10px', border: `1px solid ${colors.border}`, borderRadius: '6px' }}>
        <Search size={15} color={colors.textMuted} />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${nodes.length} nodes`}
          aria-label="Search nodes"
          style={{ border: 'none', outline: 'none', width: '100%', font: 'inherit', fontSize: '13px', color: colors.ink, background: 'transparent' }}
        />
      </div>
      <div className="nk-picker-list" ref={listRef}>
        {matches.map((node) => {
          const info = conditions[node.uid];
          const style = CONDITION_STYLE[info.condition];
          const detail = info.condition === 'offline' ? 'Offline' : info.depthCm !== null ? `${info.depthCm.toFixed(1)} cm` : style.label;
          const selected = selectedPoleId === node.uid;
          return (
            <button
              key={node.uid}
              type="button"
              className="nk-node-row"
              onClick={() => onSelectPole(node.uid)}
              aria-pressed={selected}
              aria-label={`Node ${node.number}: ${style.label}, ${detail}`}
              style={selected ? { borderColor: style.color, backgroundColor: colors.surfaceAlt } : undefined}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: style.color, flexShrink: 0 }} />
                <span style={{ flex: 1, fontWeight: 700, color: colors.ink }}>{nodeTitle(node)}</span>
                <span style={{ fontSize: '12px', fontWeight: 600, color: colors.textMuted }}>{detail}</span>
              </span>
              {(addresses[node.uid] || !node.placed) && (
                <span style={{ paddingLeft: '18px', fontSize: '12px', color: colors.textMuted }}>
                  {addresses[node.uid] ?? 'Not placed on the map'}
                </span>
              )}
            </button>
          );
        })}
        {matches.length === 0 && (
          <p style={{ margin: 0, padding: '12px', textAlign: 'center', fontSize: '12.5px', color: colors.textMuted }}>No nodes match your search.</p>
        )}
      </div>
    </section>
  );
};
