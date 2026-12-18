import React from 'react';
import type { PersistentAlert, PoleId, PoleState, TelemetryPacket, WebSocketFloodForecast } from '../../../types/telemetry';
import { KpiCard } from '../../ui/primitives';
import { colors } from '../../../theme/tokens';
import { hasDepthSensor, useRollingSample } from '../../../hooks/useNirikshaStatus';
import { countLiveHazards, LIVE_HAZARDS_LABEL, LOGGED_ALERTS_LABEL, type LiveHazard } from '../../../hooks/liveHazards';
import { useNodes } from '../../../state/nodes';
import { useNodeConditions } from '../../../hooks/useNodeConditions';
import { LiveSensorMapCard } from './LiveSensorMapCard';
import { LiveIncidentsCard } from '../../alerts/LiveIncidentsCard';
import { RecentAlertsCard, SystemStatusCard, AnalyticsOverviewCard } from './OverviewCards';
import { WaterLevelForecastCard } from './WaterLevelForecastCard';
import { AnomalyScoreCard } from './AnomalyScoreCard';
import { BatteryTrendCard } from './BatteryTrendCard';
import { VoltageTrendCard } from './VoltageTrendCard';
import { NodeTelemetryGrid } from './NodeTelemetryGrid';

interface DashboardOverviewProps {
  latestByNode: Record<number, TelemetryPacket | null>;
  poleStateMap: Record<number, PoleState>;
  forecastByPole: Partial<Record<PoleId, WebSocketFloodForecast>>;
  telemetryHistory: TelemetryPacket[];
  alerts: PersistentAlert[];
  /** Open logged alerts */
  unresolvedCount: number;
  /** The live hazard list shared with the alerts page and header */
  hazards: LiveHazard[];
  /** Warning depth in force for each node */
  thresholds: Record<number, number | null>;
  /** PostgreSQL status; null until known */
  databaseOk: boolean | null;
  selectedPoleId: PoleId;
  onSelectPole: (id: PoleId) => void;
  wsConnected: boolean;
  serialConnected: boolean;
  mqttConnected: boolean;
  onViewAlerts: () => void;
  onViewMap: () => void;
  onSetUpSite: () => void;
}

/** Change across the sampled window; hidden until there are two real samples. */
const windowDelta = (samples: number[]) => (samples.length >= 2 ? samples[samples.length - 1] - samples[0] : null);
const SAMPLE_MS = 15000;
const deltaTitle = (n: number) => `Change over the last ${Math.max(1, Math.round(((n - 1) * SAMPLE_MS) / 60000))} min of this session`;

export const DashboardOverview: React.FC<DashboardOverviewProps> = ({
  latestByNode,
  poleStateMap,
  forecastByPole,
  telemetryHistory,
  alerts,
  unresolvedCount,
  hazards,
  thresholds,
  databaseOk,
  selectedPoleId,
  onSelectPole,
  wsConnected,
  serialConnected,
  mqttConnected,
  onViewAlerts,
  onViewMap,
  onSetUpSite
}) => {
  const liveCount = countLiveHazards(hazards);

  const nodes = useNodes();
  const uids = nodes.map((n) => n.uid);
  const total = uids.length;
  const shownId = uids.includes(selectedPoleId) ? selectedPoleId : (uids[0] ?? selectedPoleId);
  const conditions = useNodeConditions(uids, latestByNode, poleStateMap, forecastByPole, thresholds);
  const shown = conditions[shownId];
  const shownPacket = latestByNode[shownId] ?? null;

  const shownNode = nodes.find((n) => n.uid === shownId);
  const shownHasSensors = shownNode ? shownNode.sensors.length > 0 : true;
  const shownState = poleStateMap[shownId];
  const relaySummary = shownNode?.role === 'gateway'
    ? {
        onlineRelays: nodes.filter((n) => n.network === shownNode.network && n.role !== 'gateway' && poleStateMap[n.uid]?.isOffline === false).length,
        totalRelays: nodes.filter((n) => n.network === shownNode.network && n.role !== 'gateway').length
      }
    : undefined;
  const list = uids.map((id) => conditions[id]);
  const online = list.filter((c) => c.condition !== 'offline').length;
  const normal = list.filter((c) => c.condition === 'normal').length;
  const attention = list.filter((c) => c.condition === 'warning' || c.condition === 'critical').length;
  const depths = list.map((c) => c.depthCm).filter((d): d is number => d !== null);
  const avgDepth = depths.length ? depths.reduce((a, b) => a + b, 0) / depths.length : null;
  const healthPct = total ? Math.round((normal / total) * 100) : 0;

  const onlineSamples = useRollingSample(online, SAMPLE_MS);
  const alertSamples = useRollingSample(unresolvedCount, SAMPLE_MS);
  const depthSamples = useRollingSample(avgDepth, SAMPLE_MS);
  const healthSamples = useRollingSample(healthPct, SAMPLE_MS);

  const linked = serialConnected || mqttConnected;
  const sensorsOk = linked && online > 0;
  const sensorsDetail = !linked
    ? 'No serial or MQTT link'
    : `${online} of ${total} nodes reporting`;

  const delta = (samples: number[], opts: { goodWhenUp?: boolean; format?: (v: number) => string } = {}) => {
    const v = windowDelta(samples);
    return v === null ? null : { value: Number(v.toFixed(2)), title: deltaTitle(samples.length), ...opts };
  };

  return (
    <div className="nk-stack">
      {/* Anything that needs action comes before the summary figures */}
      <LiveIncidentsCard hazards={hazards} onSelectPole={onSelectPole} />

      <div className="nk-kpi-row">
        <KpiCard
          label="Monitored Nodes"
          value={total}
          delta={delta(onlineSamples)}
          note={`${online} online`}
          spark={onlineSamples}
          sparkColor={colors.blue}
        />
        <KpiCard
          label={LOGGED_ALERTS_LABEL}
          alarm={databaseOk !== false && unresolvedCount > 0}
          value={databaseOk === false ? 'Unavailable' : unresolvedCount}
          note={databaseOk === false ? 'Database offline' : `${LIVE_HAZARDS_LABEL.toLowerCase()}: ${liveCount}`}
          delta={delta(alertSamples, { goodWhenUp: false })}
          spark={alertSamples}
          sparkColor={colors.critical}
        />
        <KpiCard
          label="Avg Water Depth"
          value={avgDepth === null ? 'No data' : avgDepth.toFixed(1)}
          unit={avgDepth === null ? undefined : 'cm'}
          delta={avgDepth === null ? null : delta(depthSamples, { goodWhenUp: false, format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}` })}
          note={avgDepth === null ? 'No depth readings' : undefined}
          spark={depthSamples}
          sparkColor={colors.teal}
        />
        <KpiCard
          label="System Health"
          value={`${healthPct}%`}
          delta={delta(healthSamples, { format: (v) => `${v > 0 ? '+' : ''}${Math.round(v)}%` })}
          note={`${normal} of ${total} normal`}
          spark={healthSamples}
          sparkColor={colors.normal}
        />
      </div>

      {shownNode && (
        <NodeTelemetryGrid
          node={shownNode}
          nodes={nodes}
          onSelectPole={onSelectPole}
          packet={shownPacket}
          state={shownState}
          thresholdCm={thresholds[shownId]}
          relaySummary={relaySummary}
        />
      )}

      <div className="nk-row-pair">
        <LiveSensorMapCard
          latestByNode={latestByNode}
          poleStateMap={poleStateMap}
          conditions={conditions}
          selectedPoleId={shownId}
          onSelectPole={onSelectPole}
          live={wsConnected && online > 0}
          onViewMap={onViewMap}
          onSetUpSite={onSetUpSite}
        />
        <RecentAlertsCard alerts={alerts} onViewAll={onViewAlerts} databaseOk={databaseOk} />
      </div>

      {shown && shownHasSensors && (
        <>
          <div className="nk-row-pair">
            <WaterLevelForecastCard
              poleId={shownId}
              livePackets={telemetryHistory}
              forecast={forecastByPole[shownId]}
              hasSensor={shownPacket ? hasDepthSensor(shownPacket) : Boolean(shownNode?.sensors.includes('water_depth'))}
            />
            <AnomalyScoreCard poleId={shownId} livePackets={telemetryHistory} />
          </div>

          <div className="nk-row-pair">
            <BatteryTrendCard poleId={shownId} livePackets={telemetryHistory} />
            <VoltageTrendCard poleId={shownId} livePackets={telemetryHistory} />
          </div>
        </>
      )}

      <div className="nk-row-pair">
        <AnalyticsOverviewCard databaseOk={databaseOk} />
        <SystemStatusCard
          sensorsOk={sensorsOk}
          sensorsDetail={sensorsDetail}
          databaseOk={databaseOk}
          streamOk={wsConnected}
          healthy={normal}
          warning={attention}
          offline={total - online}
        />
      </div>
    </div>
  );
};
