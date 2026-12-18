import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { PoleId } from '../../types/telemetry';
import { useGeoNodes } from '../../constants/mapConfig';
import { LeafletPoleMap, type PoleMapStatus } from '../map/LeafletPoleMap';
import { useFocusTrap } from '../ui/useFocusTrap';

interface FleetMapDialogProps {
  poleId: PoleId;
  statusByPole: Record<number, PoleMapStatus>;
  onClose: () => void;
}

/** Full interactive map for one node, reusing the Live Sensor Map component as-is. */
export const FleetMapDialog: React.FC<FleetMapDialogProps> = ({ poleId, statusByPole, onClose }) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useFocusTrap<HTMLDivElement>(true);
  const [selected, setSelected] = useState<PoleId>(poleId);
  const nodes = useGeoNodes();
  const pole = nodes.find((n) => n.id === selected);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [onClose]);

  return createPortal(
    <div className="nk-fleet-modal" role="dialog" aria-modal="true" aria-label={`Map for ${pole?.name ?? 'node'}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="nk-fleet-modal__panel" ref={panelRef}>
        <div className="nk-fleet-modal__head">
          <div>
            <h3>{pole?.name ?? 'Node'}</h3>
            {pole && (
              <p>
                Placed at {pole.lat.toFixed(4)}°, {pole.lng.toFixed(4)}°, coverage {pole.coverageRadius} m
              </p>
            )}
          </div>
          <button ref={closeRef} type="button" className="nk-fleet-modal__close" onClick={onClose} aria-label="Close map">
            <X size={18} />
          </button>
        </div>
        <div className="nk-fleet-modal__body">
          <LeafletPoleMap
            poles={nodes}
            statusByPole={statusByPole}
            selectedPoleId={selected}
            onSelectPole={setSelected}
            showMeshLinks
            showCoverage
            showGrid={false}
          />
        </div>
      </div>
    </div>,
    document.body
  );
};
