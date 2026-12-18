import React, { useEffect, useId } from 'react';
import { FileCode, X } from 'lucide-react';
import type { TelemetryPacket } from '../../types/telemetry';
import { nodeLabel } from '../../state/nodes';
import { useFocusTrap } from '../ui/useFocusTrap';

export interface HistoryPacketModalProps {
  packet: TelemetryPacket | null;
  onClose: () => void;
}

export const HistoryPacketModal: React.FC<HistoryPacketModalProps> = ({ packet, onClose }) => {
  const open = packet !== null;
  const panelRef = useFocusTrap<HTMLDivElement>(open);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!packet) return null;

  return (
    <div className="nk-modal-backdrop" onClick={onClose}>
      <div
        ref={panelRef}
        className="nk-card nk-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="nk-section__head" style={{ padding: '16px 20px', borderBottom: '1px solid #f1f5f9' }}>
          <h3 id={titleId} className="nk-section__title">
            <FileCode size={18} color="#2563eb" aria-hidden="true" />
            Packet {packet.seq}, {nodeLabel(packet.pole_id)}
          </h3>
          <button type="button" className="nk-icon-btn" onClick={onClose} aria-label="Close packet" style={{ color: '#475569' }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: '20px', overflowY: 'auto', flex: 1 }}>
          <pre className="nk-code">{JSON.stringify(packet.wire ?? packet, null, 2)}</pre>
        </div>
      </div>
    </div>
  );
};
