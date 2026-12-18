import React from 'react';
import { Sliders } from 'lucide-react';
import { nodeTitle, type NodeInfo } from '../../state/nodes';
import { Button } from '../ui/primitives';
import { parseThreshold } from '../../utils/reporting';

export interface VoltageFloodThresholdCardProps {
  /** Nodes that have a water-depth sensor */
  nodes: NodeInfo[];
  values: Record<number, string>;
  /** Limit for every node without one of its own */
  allValue: string;
  onAllChange: (value: string) => void;
  onChange: (uid: number, value: string) => void;
  onApply: () => void;
  saving?: boolean;
}

const isInvalid = (raw: string) => parseThreshold(raw) === 'invalid';

interface LimitInputProps {
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}

// Plain text with a decimal keypad: a number input would quietly empty itself on a typo
const LimitInput: React.FC<LimitInputProps> = ({ label, value, placeholder, onChange }) => {
  const invalid = isInvalid(value);
  return (
    <label className="nk-field">
      {label}
      <input className="nk-input" type="text" inputMode="decimal" placeholder={placeholder} value={value} aria-invalid={invalid} onChange={(e) => onChange(e.target.value)} />
      {invalid && <span className="nk-hazard-text" style={{ fontSize: '11.5px' }}>Enter a depth above 0 cm, or leave blank.</span>}
    </label>
  );
};

export const VoltageFloodThresholdCard: React.FC<VoltageFloodThresholdCardProps> = ({ nodes, values, allValue, onAllChange, onChange, onApply, saving = false }) => {
  const anyInvalid = isInvalid(allValue) || nodes.some((n) => isInvalid(values[n.uid] ?? ''));
  return (
    <section className="nk-card nk-section" style={{ padding: '20px' }} aria-label="Flood warning limits">
      <div className="nk-section__head" style={{ justifyContent: 'flex-start', borderBottom: '1px solid #f1f5f9', paddingBottom: '10px' }}>
        <span className="nk-hazard__icon" style={{ width: '28px', height: '28px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', color: '#2563eb' }} aria-hidden="true">
          <Sliders size={16} />
        </span>
        <div>
          <h3 className="nk-section__title">Flood warning limits</h3>
          <span className="nk-muted" style={{ fontSize: '11.5px' }}>Water-depth warning limit for all nodes, or node by node (cm)</span>
        </div>
      </div>

      <div className="nk-stack" style={{ gap: '12px', flex: 1 }}>
        <div className="nk-callout nk-callout--info" style={{ fontWeight: 500, fontSize: '11.5px' }}>
          <span>
            <strong>Alarms:</strong> any node reading above 5 V raises a critical alarm. Water at the limit raises a warning. A node&apos;s own limit wins over the limit for all nodes; with neither, it is 15 cm. A 0 V reading does not prove water is safe.
          </span>
        </div>

        <LimitInput label="All nodes warning limit (cm)" placeholder="15 (default)" value={allValue} onChange={onAllChange} />

        {nodes.length === 0 && <div className="nk-muted" style={{ fontSize: '12px' }}>No node has a water-depth sensor.</div>}

        <div className="nk-stack" style={{ gap: '12px', maxHeight: '260px', overflowY: 'auto', padding: '2px 6px 4px 2px' }}>
          {nodes.map((node) => (
            <LimitInput
              key={node.uid}
              label={`${nodeTitle(node)} warning limit (cm)`}
              placeholder={allValue ? `${allValue} (all nodes)` : '15 (default)'}
              value={values[node.uid] ?? ''}
              onChange={(value) => onChange(node.uid, value)}
            />
          ))}
        </div>
      </div>

      <Button variant="primary" onClick={onApply} disabled={saving || anyInvalid} style={{ marginTop: 'auto' }}>
        {saving ? 'Saving...' : 'Save warning limits'}
      </Button>
    </section>
  );
};
