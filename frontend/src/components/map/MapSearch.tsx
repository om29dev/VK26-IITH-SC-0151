import React, { useState } from 'react';
import { Search, MapPin, X } from 'lucide-react';
import type { PoleGeoConfig } from '../../constants/mapConfig';
import { useNodes } from '../../state/nodes';
import { useNodeAddresses } from '../../hooks/useNodeAddresses';

// OpenStreetMap's place search: no key, but one search at a time and never on every keystroke
const PLACE_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const MAX_NODE_RESULTS = 8;

export interface PlaceResult {
  label: string;
  lat: number;
  lng: number;
}

interface MapSearchProps {
  poles: PoleGeoConfig[];
  onNode: (pole: PoleGeoConfig) => void;
  onPlace: (place: PlaceResult) => void;
}

/** Finds a node by number, name or address as you type; Enter also looks the text up as a place. */
export const MapSearch: React.FC<MapSearchProps> = ({ poles, onNode, onPlace }) => {
  const addresses = useNodeAddresses(useNodes());
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<PlaceResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const nodes = words.length
    ? poles
        .filter((p) => {
          const text = `node ${p.number} ${p.name} ${p.role} ${addresses[p.id] ?? ''}`.toLowerCase();
          return words.every((w) => text.includes(w));
        })
        .slice(0, MAX_NODE_RESULTS)
    : [];

  const clear = () => {
    setQuery('');
    setPlaces(null);
    setProblem(null);
  };

  const searchPlaces = async () => {
    const q = query.trim();
    if (!q || searching) return;
    setSearching(true);
    setProblem(null);
    try {
      const res = await fetch(`${PLACE_SEARCH_URL}?${new URLSearchParams({ format: 'jsonv2', q, limit: '5' })}`);
      if (!res.ok) throw new Error(String(res.status));
      const json: Array<{ display_name: string; lat: string; lon: string }> = await res.json();
      setPlaces(json.map((r) => ({ label: r.display_name, lat: Number(r.lat), lng: Number(r.lon) })));
    } catch {
      setPlaces(null);
      setProblem('Place search is not reachable right now.');
    } finally {
      setSearching(false);
    }
  };

  const pickNode = (pole: PoleGeoConfig) => {
    onNode(pole);
    clear();
  };

  const showList = words.length > 0 && (nodes.length > 0 || places !== null || problem !== null || searching);

  return (
    <div className="nk-map-overlay nk-map-search">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          searchPlaces();
        }}
      >
        <Search size={15} aria-hidden="true" />
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPlaces(null);
            setProblem(null);
          }}
          onKeyDown={(e) => e.key === 'Escape' && clear()}
          placeholder="Search nodes or places"
          aria-label="Search the map"
        />
        {query && (
          <button type="button" aria-label="Clear search" onClick={clear}>
            <X size={14} />
          </button>
        )}
      </form>

      {showList && (
        <ul aria-label="Search results">
          {nodes.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => pickNode(p)}>
                <b>{p.name === `Node ${p.number}` ? p.name : `Node ${p.number}, ${p.name}`}</b>
                <small>{addresses[p.id] ?? p.role}</small>
              </button>
            </li>
          ))}
          {places?.map((place) => (
            <li key={`${place.lat},${place.lng}`}>
              <button
                type="button"
                onClick={() => {
                  onPlace(place);
                  clear();
                }}
              >
                <b>
                  <MapPin size={12} aria-hidden="true" /> {place.label.split(',')[0]}
                </b>
                <small>{place.label.split(',').slice(1, 4).join(',').trim()}</small>
              </button>
            </li>
          ))}
          {places?.length === 0 && <li className="nk-map-search__note">No places found.</li>}
          {searching && <li className="nk-map-search__note">Searching places...</li>}
          {problem && <li className="nk-map-search__note">{problem}</li>}
          {places === null && !searching && !problem && <li className="nk-map-search__note">Press Enter to search places too.</li>}
        </ul>
      )}
    </div>
  );
};
