import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Plus, Minus, LocateFixed, Scan, X } from 'lucide-react';
import type { PoleId } from '../../types/telemetry';
import { meshRoutes, networkColour, type PoleGeoConfig } from '../../constants/mapConfig';
import { MapSearch, type PlaceResult } from './MapSearch';
import './liveMap.css';

export type BaseLayerId = 'map' | 'satellite' | 'terrain';

export interface PoleMapStatus {
  online: boolean;
  /** Hazard label when the pole is reporting a problem (tilt, voltage, anomaly) */
  hazard: string | null;
  /** Site setup draws nodes in their network colour whether or not they report */
  neutral?: boolean;
}

interface LeafletPoleMapProps {
  poles: PoleGeoConfig[];
  statusByPole: Record<number, PoleMapStatus>;
  selectedPoleId: PoleId;
  onSelectPole: (id: PoleId) => void;
  showMeshLinks: boolean;
  showCoverage: boolean;
  showGrid: boolean;
  /** Hides the legend for small dashboard cards */
  compact?: boolean;
  /** When set, clicking a pole flies the camera to it and then hands over to the 3D inspection view */
  onInspectPole?: (id: PoleId, origin: { x: number; y: number }) => void;
  /** Pole currently open in the 3D inspection view; going back to null flies the map out again */
  inspectingPoleId?: PoleId | null;
  /** Site setup: clicking empty map reports the position */
  onPlace?: (lat: number, lng: number) => void;
  /** Site setup: markers can be dragged to a new position */
  onMove?: (id: PoleId, lat: number, lng: number) => void;
  /** Frame all nodes whenever their positions change. Off while editing, so the view stays put. */
  autoFit?: boolean;
  /** Moves the view here when it changes, for jumping to a site by coordinates */
  centre?: [number, number] | null;
}

const LOCATE_OPTIONS: PositionOptions = { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 };

// Wider than this, the fix is a Wi-Fi or internet-address estimate rather than a satellite one
const COARSE_METRES = 200;

const locationProblem = (code: number) =>
  code === 1
    ? 'Location is blocked for this page. Allow it from the address bar, then try again.'
    : 'This computer could not work out where it is. Check that location is turned on in its system settings.';

const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

const BASE_LAYERS: Record<BaseLayerId, { label: string; url: string; attribution: string; maxZoom: number; subdomains?: string }> = {
  map: {
    label: 'Map',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19
  },
  satellite: {
    label: 'Satellite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    maxZoom: 19
  },
  terrain: {
    label: 'Terrain',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: 'Map data &copy; OpenStreetMap contributors, SRTM | Style &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
    maxZoom: 17,
    subdomains: 'abc'
  }
};

const OFFLINE_RED = '#dc2626';

const TOWER_SVG =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4.9 16.1C1 12.2 1 5.8 4.9 1.9"/><path d="M7.8 4.7a6.14 6.14 0 0 0-.8 7.5"/><circle cx="12" cy="9" r="2"/>' +
  '<path d="M16.2 4.8c2 2 2.26 5.11.8 7.47"/><path d="M19.1 1.9a9.96 9.96 0 0 1 0 14.1"/><path d="M9.5 18h5"/><path d="m8 22 4-11 4 11"/></svg>';

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

const formatDistance = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

export const LeafletPoleMap: React.FC<LeafletPoleMapProps> = ({
  poles,
  statusByPole,
  selectedPoleId,
  onSelectPole,
  showMeshLinks,
  showCoverage,
  showGrid,
  compact = false,
  onInspectPole,
  inspectingPoleId = null,
  onPlace,
  onMove,
  autoFit = true,
  centre = null
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const overlayRef = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelectPole);
  const onInspectRef = useRef(onInspectPole);
  const onPlaceRef = useRef(onPlace);
  const onMoveRef = useRef(onMove);
  const fittedRef = useRef(false);
  const movedRef = useRef(false);
  const hereRef = useRef<L.LayerGroup | null>(null);
  const foundRef = useRef<L.LayerGroup | null>(null);
  const poleCountRef = useRef(poles.length);
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [focusPoleId, setFocusPoleId] = useState<number | null>(null);
  const [baseLayer, setBaseLayer] = useState<BaseLayerId>('satellite');
  const [tilesUnavailable, setTilesUnavailable] = useState<boolean>(false);

  useEffect(() => {
    onSelectRef.current = onSelectPole;
    onInspectRef.current = onInspectPole;
    onPlaceRef.current = onPlace;
    onMoveRef.current = onMove;
  }, [onSelectPole, onInspectPole, onPlace, onMove]);

  const fitToPoles = useCallback(
    (animated = false) => {
      const map = mapRef.current;
      if (!map || poles.length === 0) return;
      const bounds = L.latLngBounds([]);
      poles.forEach((p) => bounds.extend(L.latLng(p.lat, p.lng).toBounds(p.coverageRadius * 2)));
      if (animated && !prefersReducedMotion()) map.flyToBounds(bounds, { padding: [40, 40], duration: 0.9 });
      else map.fitBounds(bounds, { padding: [40, 40] });
    },
    [poles]
  );

  useEffect(() => {
    poleCountRef.current = poles.length;
  }, [poles]);

  // Automatic lookups give way to anything the operator or the node layout has framed meanwhile
  const goToMyLocation = useCallback((automatic: boolean) => {
    const map = mapRef.current;
    if (!map) return;
    if (window.isSecureContext === false) {
      setLocationNote('Browsers only share location with pages opened as localhost or over HTTPS.');
      return;
    }
    if (!navigator.geolocation) {
      setLocationNote('This browser cannot share a location.');
      return;
    }
    setLocating(true);
    setLocationNote(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (mapRef.current !== map) return;
        setLocating(false);
        const at = L.latLng(position.coords.latitude, position.coords.longitude);
        hereRef.current?.remove();
        const accuracy = position.coords.accuracy || 0;
        const coarse = accuracy > COARSE_METRES;
        const here = L.layerGroup().addTo(map);
        if (accuracy) L.circle(at, { radius: accuracy, color: '#2563eb', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(here);
        L.circleMarker(at, { radius: 7, color: '#ffffff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false }).addTo(here);
        hereRef.current = here;
        if (coarse) {
          setLocationNote(`This location is only an estimate, accurate to about ${formatDistance(accuracy)}. A phone or a computer with GPS gives a closer one.`);
        }
        if (automatic && (poleCountRef.current > 0 || movedRef.current)) return;
        // Never zoom in closer than the fix can justify
        map.setView(at, coarse ? Math.min(17, map.getBoundsZoom(at.toBounds(accuracy * 2))) : 17);
      },
      (error) => {
        if (mapRef.current !== map) return;
        setLocating(false);
        setLocationNote(locationProblem(error.code));
      },
      LOCATE_OPTIONS
    );
  }, []);

  // With nothing to frame, open where this computer is. The pause lets the node layout arrive first.
  const empty = poles.length === 0;
  useEffect(() => {
    if (!empty) return;
    const timer = window.setTimeout(() => goToMyLocation(true), 600);
    return () => window.clearTimeout(timer);
  }, [empty, goToMyLocation]);

  // Camera travels from the network view down onto the pole, then the 3D view takes over
  const flyIntoPole = useCallback((pole: PoleGeoConfig) => {
    const map = mapRef.current;
    const inspect = onInspectRef.current;
    if (!map || !inspect) return;
    const target = L.latLng(pole.lat, pole.lng);
    const zoom = Math.min(map.getMaxZoom(), 18);
    setFocusPoleId(pole.id);
    let done = false;
    let timer = 0;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      map.off('moveend', finish);
      const pt = map.latLngToContainerPoint(target);
      onInspectRef.current?.(pole.id as PoleId, { x: pt.x, y: pt.y });
    };
    if (prefersReducedMotion()) {
      map.setView(target, zoom, { animate: false });
      finish();
      return;
    }
    map.on('moveend', finish);
    // Leaflet skips moveend when already at the target; never leave the operator waiting
    timer = window.setTimeout(finish, 1700);
    map.flyTo(target, zoom, { duration: 1.1, easeLinearity: 0.2 });
  }, []);

  const goToNode = useCallback((pole: PoleGeoConfig) => {
    const map = mapRef.current;
    if (!map) return;
    movedRef.current = true;
    foundRef.current?.remove();
    map.setView([pole.lat, pole.lng], Math.max(map.getZoom(), 18), { animate: !prefersReducedMotion() });
    onSelectRef.current(pole.id as PoleId);
  }, []);

  const goToPlace = useCallback((place: PlaceResult) => {
    const map = mapRef.current;
    if (!map) return;
    movedRef.current = true;
    foundRef.current?.remove();
    const found = L.layerGroup().addTo(map);
    L.circleMarker([place.lat, place.lng], { radius: 8, color: '#ffffff', weight: 3, fillColor: '#f97316', fillOpacity: 1 })
      .bindTooltip(escapeHtml(place.label.split(',')[0]), { direction: 'top', offset: [0, -8] })
      .addTo(found);
    foundRef.current = found;
    map.setView([place.lat, place.lng], 17, { animate: !prefersReducedMotion() });
  }, []);

  // Back from the 3D view: pull the camera out to the whole network again
  const prevInspecting = useRef<PoleId | null>(inspectingPoleId);
  useEffect(() => {
    const prev = prevInspecting.current;
    prevInspecting.current = inspectingPoleId;
    if (prev !== null && inspectingPoleId === null) {
      setFocusPoleId(null);
      fitToPoles(true);
    }
  }, [inspectingPoleId, fitToPoles]);

  // Create the Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;
    const map = L.map(el, { zoomControl: false, attributionControl: true, zoomSnap: 0.25 });
    L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 160 }).addTo(map);
    overlayRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    // The whole world until a node is placed or a location is known
    map.setView([20, 0], 2);
    map.on('dragstart', () => {
      movedRef.current = true;
    });
    map.on('click', (e: L.LeafletMouseEvent) => {
      if (!onPlaceRef.current) return;
      // Placing a node must never move the view out from under the pointer
      movedRef.current = true;
      fittedRef.current = true;
      onPlaceRef.current(e.latlng.lat, e.latlng.lng);
    });

    // Keep Leaflet's size in step with the card (fullscreen toggle, window resizes)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => map.invalidateSize());
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      // Leaflet finishes a zoom on a timer and throws if the map is gone by then
      (map as unknown as { _animatingZoom: boolean })._animatingZoom = false;
      map.remove();
      mapRef.current = null;
      overlayRef.current = null;
      baseLayerRef.current = null;
      hereRef.current = null;
      foundRef.current = null;
    };
  }, []);

  // Frame the poles on mount and whenever the pole geometry itself changes; a parent
  // re-render must never snap the view back after the operator has panned or zoomed.
  const poleGeometryKey = poles.map((p) => `${p.id}:${p.lat}:${p.lng}:${p.coverageRadius}`).join('|');
  const fitRef = useRef(fitToPoles);
  useEffect(() => {
    fitRef.current = fitToPoles;
  }, [fitToPoles]);
  useEffect(() => {
    if (!autoFit && fittedRef.current) return;
    if (poleGeometryKey) fittedRef.current = true;
    fitRef.current();
  }, [poleGeometryKey, autoFit]);

  useEffect(() => {
    if (!centre) return;
    movedRef.current = true;
    mapRef.current?.setView(centre, 17);
  }, [centre]);

  // Base layer switching, with an honest notice when tiles cannot be fetched (air-gapped sites)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const cfg = BASE_LAYERS[baseLayer];
    let loaded = 0;
    let failed = 0;
    const layer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      ...(cfg.subdomains ? { subdomains: cfg.subdomains } : {})
    });
    layer.on('tileload', () => {
      loaded += 1;
      setTilesUnavailable(false);
    });
    layer.on('tileerror', () => {
      failed += 1;
      if (loaded === 0 && failed >= 3) setTilesUnavailable(true);
    });
    if (baseLayerRef.current) map.removeLayer(baseLayerRef.current);
    layer.addTo(map);
    layer.bringToBack();
    baseLayerRef.current = layer;
  }, [baseLayer]);

  // Poles, coverage circles, mesh links and grid
  useEffect(() => {
    const map = mapRef.current;
    const group = overlayRef.current;
    if (!map || !group) return;
    group.clearLayers();

    if (showGrid) {
      const b = map.getBounds().pad(1);
      const step = 0.002; // ~220 m of latitude
      const lineStyle: L.PolylineOptions = { color: '#ffffff', weight: 1, opacity: 0.35, interactive: false };
      for (let lat = Math.floor(b.getSouth() / step) * step; lat <= b.getNorth(); lat += step) {
        L.polyline([[lat, b.getWest()], [lat, b.getEast()]], lineStyle).addTo(group);
      }
      for (let lng = Math.floor(b.getWest() / step) * step; lng <= b.getEast(); lng += step) {
        L.polyline([[b.getSouth(), lng], [b.getNorth(), lng]], lineStyle).addTo(group);
      }
    }

    if (showCoverage) {
      poles.forEach((p) => {
        const online = statusByPole[p.id]?.online;
        const colour = online ? networkColour(p.network) : '#94a3b8';
        L.circle([p.lat, p.lng], {
          radius: p.coverageRadius,
          color: colour,
          weight: 1.5,
          opacity: 0.6,
          fillColor: colour,
          fillOpacity: p.id === selectedPoleId ? 0.14 : 0.07,
          interactive: false
        }).addTo(group);
      });
    }

    if (showMeshLinks) {
      meshRoutes(poles).links.forEach(({ from: p, to: next, metres }) => {
        const a = L.latLng(p.lat, p.lng);
        const b = L.latLng(next.lat, next.lng);
        const linkUp = Boolean(statusByPole[p.id]?.online && statusByPole[next.id]?.online);
        L.polyline([a, b], { color: '#ffffff', weight: 6, opacity: 0.55, interactive: false }).addTo(group);
        L.polyline([a, b], { color: networkColour(p.network), weight: 3, opacity: linkUp ? 1 : 0.6, dashArray: '10 8', interactive: false }).addTo(group);
        // Distance labels would pile up on a small card or a crowded site
        if (compact || poles.length > 6) return;
        // Sit the label nearer the relay end so it never covers the gateway's own label.
        const t = 0.4;
        const mid = L.latLng(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t);
        L.marker(mid, {
          interactive: false,
          keyboard: false,
          icon: L.divIcon({
            className: 'nk-rf-icon',
            html: `<span class="nk-rf-label" title="Straight-line distance between the placed positions">${formatDistance(metres)}</span>`,
            iconSize: [0, 0]
          })
        }).addTo(group);
      });
    }

    poles.forEach((p) => {
      const st = statusByPole[p.id] ?? { online: false, hazard: null };
      const selected = p.id === selectedPoleId;
      const focused = p.id === focusPoleId;
      const pin = !st.online && !st.neutral ? OFFLINE_RED : networkColour(p.network);
      const html =
        `<div class="nk-pole${selected ? ' nk-pole--selected' : ''}${focused ? ' nk-pole--focus' : ''}">` +
        `<div class="nk-pole__pin${p.isGateway ? ' nk-pole__pin--gateway' : ''}" style="background:${pin}">` +
        (p.isGateway ? TOWER_SVG : `<b>${p.number}</b>`) +
        (st.hazard ? `<span class="nk-pole__warn" title="${escapeHtml(st.hazard)}">!</span>` : '') +
        `</div>` +
        `<div class="nk-pole__label">${p.isGateway ? `${p.number} Gateway` : `Node ${p.number}`}</div>` +
        `</div>`;
      const marker = L.marker([p.lat, p.lng], {
        title: st.neutral ? `${p.name}, ${p.role}` : `${p.name}, ${p.role}: ${st.online ? 'online' : 'offline'}${st.hazard ? `, ${st.hazard}` : ''}`,
        alt: p.name,
        riseOnHover: true,
        draggable: Boolean(onMoveRef.current),
        zIndexOffset: selected ? 1000 : 0,
        icon: L.divIcon({ className: 'nk-pole-icon', html, iconSize: [96, 62], iconAnchor: [48, 18] })
      });
      const activate = () => {
        onSelectRef.current(p.id);
        flyIntoPole(p);
      };
      marker.on('click', activate);
      marker.on('dragend', () => {
        const at = marker.getLatLng();
        onMoveRef.current?.(p.id, at.lat, at.lng);
      });
      marker.on('keypress', (e: L.LeafletKeyboardEvent) => {
        if (e.originalEvent.key === 'Enter' || e.originalEvent.key === ' ') activate();
      });
      marker.addTo(group);
    });
  }, [poles, statusByPole, selectedPoleId, focusPoleId, flyIntoPole, showMeshLinks, showCoverage, showGrid, compact]);

  return (
    <div className={compact ? 'nk-livemap nk-livemap--compact' : 'nk-livemap'}>
      <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />

      <div className="nk-map-overlay nk-layer-tabs" role="group" aria-label="Base map">
        {(Object.keys(BASE_LAYERS) as BaseLayerId[]).map((id) => (
          <button key={id} type="button" aria-pressed={baseLayer === id} onClick={() => setBaseLayer(id)}>
            {BASE_LAYERS[id].label}
          </button>
        ))}
      </div>

      <MapSearch poles={poles} onNode={goToNode} onPlace={goToPlace} />

      {tilesUnavailable && (
        <div className="nk-map-overlay nk-tiles-note" role="status">
          Map tiles could not be loaded (no internet connection). Pole positions, links and coverage are still shown.
        </div>
      )}

      {locationNote && (
        <div className="nk-map-overlay nk-location-note" role="status">
          <span>{locationNote}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setLocationNote(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      <div className="nk-map-overlay nk-zoom">
        <div className="nk-zoom__group">
          <button type="button" aria-label="Zoom in" onClick={() => mapRef.current?.zoomIn()}>
            <Plus size={22} />
          </button>
          <button type="button" aria-label="Zoom out" onClick={() => mapRef.current?.zoomOut()}>
            <Minus size={22} />
          </button>
        </div>
        <button type="button" className="nk-zoom__locate" aria-label="My location" title="My location" aria-busy={locating} disabled={locating} onClick={() => goToMyLocation(false)}>
          <LocateFixed size={21} />
        </button>
        {poles.length > 0 && (
          <button type="button" className="nk-zoom__locate" aria-label="Fit all nodes in view" title="Fit all nodes in view" onClick={() => fitToPoles()}>
            <Scan size={21} />
          </button>
        )}
      </div>

      {!compact && <div className="nk-map-overlay nk-legend" aria-label="Map legend">
        {[...new Set(poles.map((p) => p.network))].sort((a, b) => a - b).map((network) => (
          <span key={network}>
            <i style={{ width: '14px', height: '14px', borderRadius: '50%', background: networkColour(network) }} /> Network {network}
          </span>
        ))}
        <span>
          <i style={{ width: '14px', height: '14px', borderRadius: '50%', background: OFFLINE_RED }} /> Offline
        </span>
      </div>}
    </div>
  );
};
