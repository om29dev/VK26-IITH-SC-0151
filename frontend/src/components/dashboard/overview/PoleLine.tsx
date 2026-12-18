import React from 'react';
import type { PoleId, TelemetryPacket } from '../../../types/telemetry';
import type { PoleConditionInfo } from '../../../hooks/useNirikshaStatus';
import { DEFAULT_FLOOD_WARNING_CM } from '../../../constants/hazards';
import { nodeLabel, useNodes } from '../../../state/nodes';
import { CONDITION_STYLE, colors } from '../../../theme/tokens';

interface PoleLineProps {
  uids: PoleId[];
  conditions: Record<number, PoleConditionInfo>;
  latestByNode: Record<number, TelemetryPacket | null>;
  thresholds: Record<number, number | null>;
  selectedPoleId: PoleId;
  onSelectPole: (id: PoleId) => void;
}

const GROUND = 104;
const LIMIT_HEIGHT = 36;

/** Every pole on its wire: water drawn against the warning limit, lean from the measured angle. */
export const PoleLine: React.FC<PoleLineProps> = ({ uids, conditions, latestByNode, thresholds, selectedPoleId, onSelectPole }) => {
  const nodes = useNodes();
  return (
    <section className="nk-poleline" aria-label="Pole line">
      {uids.map((uid) => {
        const info = conditions[uid];
        const offline = info.condition === 'offline';
        const packet = offline ? null : latestByNode[uid];
        const limit = thresholds[uid] ?? DEFAULT_FLOOD_WARNING_CM;
        const water = info.depthCm === null ? 0 : Math.min((info.depthCm / limit) * LIMIT_HEIGHT, GROUND - 24);
        const lean = packet?.is_upright === false ? 25 : 0;
        const stroke = offline ? colors.offline : info.condition === 'critical' ? colors.critical : colors.ink;
        const number = nodes.find((n) => n.uid === uid)?.number ?? uid;
        const reason = info.reasons[0] ?? CONDITION_STYLE[info.condition].label;
        // The line under the tag already gives the depth and its limit
        const status = reason.startsWith('Water at') ? 'High water' : reason;

        return (
          <button
            key={uid}
            type="button"
            className="nk-pole"
            aria-pressed={uid === selectedPoleId}
            aria-label={`${nodeLabel(uid)} on the pole line: ${status}`}
            onClick={() => onSelectPole(uid)}
          >
            <svg aria-hidden="true">
              <line x1="0" x2="100%" y1="20" y2="20" stroke={colors.borderStrong} strokeWidth="1.5" />
              {water > 0 && <rect x="14%" width="72%" y={GROUND - water} height={water} fill={colors.blue} opacity="0.18" />}
              {info.depthCm !== null && (
                <line x1="14%" x2="86%" y1={GROUND - LIMIT_HEIGHT} y2={GROUND - LIMIT_HEIGHT} stroke={colors.warning} strokeDasharray="4 4" />
              )}
              <line x1="0" x2="100%" y1={GROUND} y2={GROUND} stroke={colors.borderStrong} strokeWidth="1.5" />
              <svg x="50%" y={GROUND} overflow="visible">
                <g transform={`rotate(${lean})`} stroke={stroke} strokeLinecap="round" strokeDasharray={offline ? '5 5' : undefined}>
                  <line x1="0" x2="0" y1="0" y2="-92" strokeWidth="6" />
                  <line x1="-18" x2="18" y1="-84" y2="-84" strokeWidth="4" />
                </g>
              </svg>
            </svg>
            <span className={`nk-pole-tag${info.condition === 'critical' ? ' nk-pole-tag--critical' : ''}`}>{number}</span>
            <span className="nk-pole__reading" style={{ color: info.condition === 'normal' ? colors.normal : info.condition === 'offline' ? colors.textMuted : info.condition === 'warning' ? '#92400e' : colors.critical }}>
              {status}
            </span>
            <span className="nk-pole__detail">
              {offline ? 'Offline' : info.depthCm === null ? 'Water 0.0 cm' : `Water ${info.depthCm.toFixed(1)} of ${limit} cm`}
            </span>
          </button>
        );
      })}
    </section>
  );
};
