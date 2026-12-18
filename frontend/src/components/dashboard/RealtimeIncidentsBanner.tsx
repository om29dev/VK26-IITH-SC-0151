// Displays active critical incidents and flood warnings across monitored poles.
import React from 'react';
import { ExternalLink, Zap, AlertTriangle, Activity, Droplets } from 'lucide-react';
import { nodeLabel, useNodes } from '../../state/nodes';
import { DEFAULT_FLOOD_WARNING_CM, VOLTAGE_ALARM_V } from '../../constants/hazards';
import type { PoleId, TelemetryPacket, PoleState } from '../../types/telemetry';

interface RealtimeIncidentsBannerProps {
  latestByNode: Record<number, TelemetryPacket | null>;
  poleStateMap: Record<number, PoleState>;
  onJumpToPole: (poleId: PoleId) => void;
  /** Per-node water warning depth in cm, where calibrated */
  thresholds?: Record<number, number | null>;
}

export const RealtimeIncidentsBanner: React.FC<RealtimeIncidentsBannerProps> = ({
  latestByNode,
  poleStateMap,
  onJumpToPole,
  thresholds
}) => {
  const nodes = useNodes();
  const realTimeIncidents = React.useMemo(() => {
    const voltagePoles: PoleId[] = [];
    const floodPoles: PoleId[] = [];
    const downPoles: PoleId[] = [];
    const mlAnomalyPoles: PoleId[] = [];
    const offlinePoles: PoleId[] = [];

    nodes.forEach(({ uid }) => {
      const pkt = latestByNode[uid];
      const st = poleStateMap[uid];

      if (!st || st.isOffline) {
        offlinePoles.push(uid);
      } else {
        if (st.isDown) downPoles.push(uid);
        if ((pkt?.voltage ?? 0) > VOLTAGE_ALARM_V) voltagePoles.push(uid);
        if ((pkt?.water_depth ?? 0) >= (thresholds?.[uid] ?? DEFAULT_FLOOD_WARNING_CM)) floodPoles.push(uid);
        if (pkt?.is_ml_anomaly) mlAnomalyPoles.push(uid);
      }
    });

    return [
      ...(voltagePoles.length > 0 ? [{
        id: 'voltage',
        title: `Voltage Hazard (>${VOLTAGE_ALARM_V} V)`,
        severity: 'critical' as const,
        description: 'Voltage detected at the node. Keep clear and isolate power.',
        poles: voltagePoles,
        icon: Zap
      }] : []),
      ...(downPoles.length > 0 ? [{
        id: 'down',
        title: 'Node tilted or fallen',
        severity: 'critical' as const,
        description: 'The tilt switch or tilt angle shows the pole is no longer upright.',
        poles: downPoles,
        icon: AlertTriangle
      }] : []),
      ...(floodPoles.length > 0 ? [{
        id: 'flood',
        title: 'Water Level High',
        severity: 'warning' as const,
        description: 'Water depth reached the warning limit.',
        poles: floodPoles,
        icon: Droplets
      }] : []),
      ...(mlAnomalyPoles.length > 0 ? [{
        id: 'ml_anomaly',
        title: 'Unusual sensor pattern',
        severity: 'warning' as const,
        description: 'The anomaly model flagged readings that do not match normal behaviour.',
        poles: mlAnomalyPoles,
        icon: Activity
      }] : []),
      ...(offlinePoles.length > 0 ? [{
        id: 'offline',
        title: 'Node not reporting',
        severity: 'warning' as const,
        description: 'No data for more than 7 seconds. Check power and radio range.',
        poles: offlinePoles,
        icon: AlertTriangle
      }] : [])
    ];
  }, [nodes, latestByNode, poleStateMap, thresholds]);

  if (realTimeIncidents.length === 0) return null;

  return (
    <div
      style={{
        backgroundColor: '#ffffff',
        border: '1px solid #e6edf5',
        borderRadius: '14px',
        padding: '16px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        boxShadow: '0 6px 24px rgba(15, 45, 90, 0.06), 0 1px 2px rgba(15, 45, 90, 0.04)'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span
            style={{
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              backgroundColor: '#ef4444',
              boxShadow: '0 0 0 3px rgba(239,68,68,0.14)'
            }}
          />
          <h3 style={{ fontSize: '14px', fontWeight: '700', color: '#0f172a', margin: 0 }}>
            Live Hazards
          </h3>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {realTimeIncidents.map((incident) => {
          const Icon = incident.icon;
          const isCrit = incident.severity === 'critical';
          return (
            <div
              key={incident.id}
              style={{
                backgroundColor: isCrit ? '#fef2f2' : '#fffbeb',
                border: isCrit ? '1px solid #fca5a5' : '1px solid #fde68a',
                borderLeft: `4px solid ${isCrit ? '#dc2626' : '#d97706'}`,
                borderRadius: '10px',
                padding: '12px 16px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '8px',
                    backgroundColor: isCrit ? '#fef2f2' : '#fffbeb',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: isCrit ? '#dc2626' : '#b45309',
                    flexShrink: 0
                  }}
                >
                  <Icon style={{ width: '18px', height: '18px' }} />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '13px', fontWeight: '700', color: '#0f172a' }}>
                      {incident.title}
                    </span>
                    <span
                      style={{
                        fontSize: '10px',
                        fontWeight: '700',
                        textTransform: 'uppercase',
                        padding: '1px 6px',
                        borderRadius: '4px',
                        backgroundColor: isCrit ? '#fef2f2' : '#fffbeb',
                        color: isCrit ? '#dc2626' : '#b45309'
                      }}
                    >
                      LIVE
                    </span>
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                    {incident.description}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {incident.poles.map((p) => (
                  <button
                    key={p}
                    onClick={() => onJumpToPole(p)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '5px 10px',
                      borderRadius: '8px',
                      border: '1px solid #d5dfeb',
                      backgroundColor: '#ffffff',
                      color: '#0f172a',
                      fontSize: '11px',
                      fontWeight: '600',
                      cursor: 'pointer'
                    }}
                  >
                    <span>{nodeLabel(p)}</span>
                    <ExternalLink style={{ width: '11px', height: '11px' }} />
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
