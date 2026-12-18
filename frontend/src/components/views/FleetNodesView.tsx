import React, { useState, useMemo, useCallback } from 'react';
import type { PoleId, TelemetryPacket, PoleState } from '../../types/telemetry';
import { FleetFilterBar, type FleetStatusFilter } from '../fleet/FleetFilterBar';
import { FleetNodeCard } from '../fleet/FleetNodeCard';
import { FleetMapDialog } from '../fleet/FleetMapDialog';
import type { PoleMapStatus } from '../map/LeafletPoleMap';
import { SENSOR_LABELS, isPlaced, nodeTitle, roleLabel, useNodes, type NodeInfo } from '../../state/nodes';
import '../fleet/fleetNodes.css';

interface FleetNodesViewProps {
  latestByNode: Record<number, TelemetryPacket | null>;
  poleStateMap: Record<number, PoleState>;
  onSelectPole: (poleId: PoleId) => void;
}

interface FleetPole {
  id: PoleId;
  node: NodeInfo;
  name: string;
  type: string;
  isRoot: boolean;
  /** Fitted sensors and role, so searching by sensor finds the right node */
  keywords: string;
  packet: TelemetryPacket | null;
}

export const FleetNodesView: React.FC<FleetNodesViewProps> = ({
  latestByNode,
  poleStateMap,
  onSelectPole
}) => {
  const nodes = useNodes();
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<FleetStatusFilter>('all');
  const [isFilterOpen, setIsFilterOpen] = useState<boolean>(false);
  const [mapPoleId, setMapPoleId] = useState<PoleId | null>(null);

  const allPoles: FleetPole[] = useMemo(
    () =>
      nodes.map((node) => ({
        id: node.uid,
        node,
        name: nodeTitle(node),
        type: roleLabel(node),
        isRoot: node.role === 'gateway',
        keywords: `${node.sensors.map((s) => SENSOR_LABELS[s]).join(' ')} ${node.hardware_id ?? ''}`,
        packet: latestByNode[node.uid] ?? null
      })),
    [nodes, latestByNode]
  );

  const isOnline = useCallback((pole: FleetPole) => poleStateMap[pole.id]?.isOffline === false, [poleStateMap]);

  const networkStats = useMemo(() => {
    const map: Record<number, { onlineRelays: number; totalRelays: number }> = {};
    for (const p of allPoles) {
      if (p.isRoot) continue;
      const entry = (map[p.node.network] ??= { onlineRelays: 0, totalRelays: 0 });
      entry.totalRelays += 1;
      if (isOnline(p)) entry.onlineRelays += 1;
    }
    return map;
  }, [allPoles, isOnline]);

  const filteredPoles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allPoles.filter((pole) => {
      const state = poleStateMap[pole.id];
      const isDown = state?.isDown;
      const online = isOnline(pole);

      if (statusFilter === 'down' && !isDown) return false;
      if (statusFilter === 'offline' && online) return false;
      if (statusFilter === 'online' && (!online || isDown)) return false;

      if (q) {
        const haystack = `${pole.name} ${pole.type} ${pole.keywords} node ${pole.node.number}`.toLowerCase();
        if (!haystack.includes(q) && String(pole.node.number) !== q) return false;
      }
      return true;
    });
  }, [allPoles, poleStateMap, searchQuery, statusFilter, isOnline]);

  const onlineCount = allPoles.filter(isOnline).length;

  const statusByPole = useMemo(() => {
    const out: Record<number, PoleMapStatus> = {};
    for (const pole of allPoles) {
      const online = isOnline(pole);
      const tilted = poleStateMap[pole.id]?.isDown;
      out[pole.id] = { online, hazard: online && tilted ? 'Tilted' : null };
    }
    return out;
  }, [allPoles, poleStateMap, isOnline]);

  const closeFilter = useCallback(() => setIsFilterOpen(false), []);
  const closeMap = useCallback(() => setMapPoleId(null), []);

  return (
    <div className="nk-fleet">
      <FleetFilterBar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        isFilterOpen={isFilterOpen}
        onToggleFilterOpen={() => setIsFilterOpen((prev) => !prev)}
        onCloseFilter={closeFilter}
        showingCount={filteredPoles.length}
        totalCount={allPoles.length}
        onlineCount={onlineCount}
      />

      <div className="nk-fleet-grid">
        {filteredPoles.length === 0 ? (
          <div className="nk-fleet-empty">No nodes match the current search or status filter.</div>
        ) : (
          filteredPoles.map((pole) => (
            <FleetNodeCard
              key={pole.id}
              node={pole.node}
              name={pole.name}
              type={pole.type}
              packet={pole.packet}
              state={poleStateMap[pole.id]}
              isRoot={pole.isRoot}
              relaySummary={pole.isRoot ? networkStats[pole.node.network] : undefined}
              site={isPlaced(pole.node) ? { lat: pole.node.lat, lng: pole.node.lng } : null}
              onSelectPole={onSelectPole}
              onExpandMap={setMapPoleId}
            />
          ))
        )}
      </div>

      {mapPoleId !== null && <FleetMapDialog poleId={mapPoleId} statusByPole={statusByPole} onClose={closeMap} />}
    </div>
  );
};
