import { nodeNumber } from '../../state/nodes';
import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Maximize } from 'lucide-react';

interface FleetMapThumbProps {
  poleId: number;
  lat: number;
  lng: number;
  online: boolean;
  onExpand: () => void;
}

const IMAGERY_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const PIN_SVG =
  '<svg width="34" height="44" viewBox="0 0 34 44" aria-hidden="true">' +
  '<path d="M17 1C8.2 1 1 8 1 16.7 1 28.4 17 43 17 43s16-14.6 16-26.3C33 8 25.8 1 17 1z" fill="currentColor" stroke="#ffffff" stroke-width="2.2"/>' +
  '<circle cx="17" cy="16.5" r="6.2" fill="#ffffff"/></svg>';

/** Static satellite preview of one node's placed position. Non-interactive; the expand button opens the full map. */
export const FleetMapThumb: React.FC<FleetMapThumbProps> = ({ poleId, lat, lng, online, onExpand }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const [tilesFailed, setTilesFailed] = useState(false);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const map = L.map(el, {
      center: [lat, lng],
      zoom: 17,
      zoomControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      touchZoom: false,
      inertia: false
    });
    map.attributionControl.setPrefix(false);

    let loaded = 0;
    let failed = 0;
    L.tileLayer(IMAGERY_URL, { maxZoom: 19, attribution: 'Imagery &copy; Esri' })
      .on('tileload', () => {
        loaded += 1;
        setTilesFailed(false);
      })
      .on('tileerror', () => {
        failed += 1;
        if (loaded === 0 && failed >= 2) setTilesFailed(true);
      })
      .addTo(map);

    markerRef.current = L.marker([lat, lng], { interactive: false, keyboard: false }).addTo(map);

    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(el);
    return () => {
      observer.disconnect();
      map.remove();
      markerRef.current = null;
    };
  }, [lat, lng]);

  // Ripple only animates while packets are actually arriving
  useEffect(() => {
    markerRef.current?.setIcon(
      L.divIcon({
        className: 'nk-fleet-pin-icon',
        iconSize: [120, 120],
        iconAnchor: [60, 60],
        html:
          `<div class="nk-fleet-pin${online ? ' is-live' : ''}" style="--pin:${online ? '#2563eb' : '#64748b'};color:${online ? '#2563eb' : '#64748b'}">` +
          '<span class="nk-fleet-pin__ring r3"></span><span class="nk-fleet-pin__ring r2"></span><span class="nk-fleet-pin__ring r1"></span>' +
          `${PIN_SVG}<b class="nk-fleet-pin__label">${nodeNumber(poleId)}</b></div>`
      })
    );
  }, [online, poleId, lat, lng]);

  return (
    <div className="nk-fleet-thumb">
      <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} aria-hidden="true" />
      {tilesFailed && (
        <div className="nk-fleet-thumb__note">
          <b>Satellite imagery unavailable offline</b>
          <span>
            Node {nodeNumber(poleId)}: {lat.toFixed(4)}°, {lng.toFixed(4)}°
          </span>
        </div>
      )}
      <button type="button" className="nk-fleet-thumb__expand" onClick={onExpand} aria-label={`Expand map for node ${nodeNumber(poleId)}`} title="Expand map">
        <Maximize size={19} />
      </button>
    </div>
  );
};
