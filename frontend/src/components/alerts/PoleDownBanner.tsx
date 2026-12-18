import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { PoleId, TelemetryPacket } from '../../types/telemetry';
import { nodeLabel } from '../../state/nodes';
import { readTilt } from '../../utils/tilt';
import { TILT_ALARM_DEG } from '../../constants/hazards';

interface PoleDownBannerProps {
  latestByNode: Record<number, TelemetryPacket | null>;
  onOpenPole: (poleId: PoleId) => void;
}

/** Red banner across the top of every page while any pole's latest reading says it is down. */
export const PoleDownBanner: React.FC<PoleDownBannerProps> = ({ latestByNode, onOpenPole }) => {
  const down = Object.entries(latestByNode)
    .filter(([, pkt]) => readTilt(pkt) === true || (typeof pkt?.tilt_angle === 'number' && pkt.tilt_angle >= TILT_ALARM_DEG))
    .map(([uid]) => Number(uid) as PoleId);
  if (down.length === 0) return null;

  return (
    <div
      role="alert"
      style={{
        backgroundColor: '#fff1f2',
        border: '1px solid #fecdd3',
        borderLeft: '5px solid #e11d48',
        borderRadius: '8px',
        padding: '14px 18px',
        marginBottom: '16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '12px'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <AlertTriangle size={22} color="#e11d48" style={{ flexShrink: 0 }} aria-hidden="true" />
        <div>
          <strong style={{ fontSize: '14px', color: '#9f1239' }}>
            Critical Hardware Alert: Pole Tilt Detected on {down.map((id) => nodeLabel(id)).join(', ')}
          </strong>
          <p style={{ fontSize: '12px', color: '#be123c', margin: '2px 0 0' }}>
            Tilt switch or IMU angle indicates the pole may no longer be upright. Immediate physical inspection recommended.
          </p>
        </div>
      </div>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        {down.map((poleId) => (
          <button
            key={poleId}
            type="button"
            onClick={() => onOpenPole(poleId)}
            style={{
              padding: '5px 12px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              backgroundColor: '#ffffff',
              color: '#be123c',
              border: '1px solid #fda4af'
            }}
          >
            View {nodeLabel(poleId)}
          </button>
        ))}
      </div>
    </div>
  );
};
