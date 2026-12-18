import React from 'react';
import { Zap, X, Volume2, VolumeX, ShieldAlert, MapPin, Compass, Droplets, Flame, Thermometer, Wind } from 'lucide-react';
import type { PoleId, TelemetryPacket } from '../../types/telemetry';
import type { Emergency } from '../../hooks/useEmergencyAlarm';
import { useNodeAddresses } from '../../hooks/useNodeAddresses';
import { getNode, nodeLabel, useNodes } from '../../state/nodes';
import { readTilt } from '../../utils/tilt';
import { useFocusTrap } from '../ui/useFocusTrap';

/** Water depth applied until a node's own limit is calibrated */
const DEFAULT_WATER_LIMIT_CM = 15;

interface VoltageEmergencyModalProps {
  /** Emergencies the operator has not acknowledged yet */
  emergencies: Emergency[];
  onAcknowledge: () => void;
  audioMuted: boolean;
  onToggleMute: () => void;
  onNavigateToLocation: (poleId: PoleId) => void;
  /** Latest packet per node, for the tilt and water readings shown beside the voltage */
  packets?: Record<number, TelemetryPacket | null>;
  /** Calibrated water limit per node, centimetres */
  waterLimits?: Record<number, number | null>;
}

const waterDepth = (pkt: TelemetryPacket | null | undefined): number | null => {
  if (!pkt || pkt.sensors?.water_depth?.status === 'NOT_CONNECTED') return null;
  return typeof pkt.water_depth === 'number' && Number.isFinite(pkt.water_depth) ? pkt.water_depth : null;
};

const sensorValue = (
  pkt: TelemetryPacket | null | undefined,
  key: 'temperature' | 'mq2' | 'mq7'
): number | null => {
  if (!pkt || pkt.sensors?.[key]?.status === 'NOT_CONNECTED') return null;
  const value = pkt[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const pill = (bg: string, fg: string): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '3px',
  backgroundColor: bg,
  color: fg,
  fontSize: '10.5px',
  fontWeight: 800,
  padding: '2px 7px',
  borderRadius: '4px',
  letterSpacing: '0.03em',
  textTransform: 'uppercase',
  whiteSpace: 'nowrap',
  lineHeight: 1.2
});

const actionButton: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '8px 12px',
  borderRadius: '6px',
  fontSize: '12px',
  fontWeight: 700,
  border: '1px solid #cbd5e1',
  backgroundColor: '#ffffff',
  color: '#334155',
  cursor: 'pointer',
  whiteSpace: 'nowrap'
};

/**
 * Critical SOS dialog for a live voltage or a fallen pole. It stays up, with the siren,
 * until the operator acknowledges it; a pole that goes silent is treated as still live.
 */
export const VoltageEmergencyModal: React.FC<VoltageEmergencyModalProps> = (props) => {
  if (props.emergencies.length === 0) return null;
  return <EmergencyDialog {...props} />;
};

const EmergencyDialog: React.FC<VoltageEmergencyModalProps> = ({
  emergencies,
  onAcknowledge,
  audioMuted,
  onToggleMute,
  onNavigateToLocation,
  packets = {},
  waterLimits = {}
}) => {
  // The siren is sounding: keyboard users land on the dialog and cannot tab behind it
  const dialogRef = useFocusTrap<HTMLDivElement>(true);
  const addresses = useNodeAddresses(useNodes());

  // One card per pole, whichever of its hazards raised the alarm
  const poles = [...new Set(emergencies.map((e) => e.poleId))];
  const anyVoltage = emergencies.some((e) => e.kind === 'voltage');
  const anyFire = emergencies.some((e) => e.kind === 'fire');
  const heading = anyVoltage
    ? 'WATER ELECTRIFICATION & INUNDATION HAZARD DETECTED'
    : anyFire
      ? 'FIRE AND COMBUSTION HAZARD DETECTED'
      : 'POLE DOWN: STRUCTURAL TILT HAZARD DETECTED';

  return (
    <>
      {/* Red flashing wash over the whole screen */}
      <div className="screen-emergency-active" aria-hidden="true" />

      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'radial-gradient(circle at 50% 45%, rgba(220, 38, 38, 0.45) 0%, rgba(153, 27, 27, 0.6) 45%, rgba(15, 23, 42, 0.88) 100%)',
          backdropFilter: 'blur(7px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '16px',
          boxShadow: 'inset 0 0 160px rgba(220, 38, 38, 0.65)'
        }}
      >
        <div
          ref={dialogRef}
          role="alertdialog"
          aria-modal="true"
          tabIndex={-1}
          aria-labelledby="emergency-title"
          style={{
            backgroundColor: '#ffffff',
            borderRadius: '12px',
            border: '3px solid #dc2626',
            boxShadow: '0 25px 70px -5px rgba(220, 38, 38, 0.75), 0 0 45px rgba(239, 68, 68, 0.5), 0 0 0 2px #b91c1c',
            maxWidth: '720px',
            width: '100%',
            maxHeight: '92vh',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column'
          }}
        >
          {/* Hazard stripe */}
          <div style={{ background: 'repeating-linear-gradient(45deg, #b91c1c, #b91c1c 12px, #991b1b 12px, #991b1b 24px)', height: '8px', flexShrink: 0 }} />

          <div
            style={{
              backgroundColor: '#dc2626',
              color: '#ffffff',
              padding: '14px 20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              borderBottom: '2px solid #b91c1c',
              flexShrink: 0
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div style={{ backgroundColor: '#ffffff', color: '#dc2626', padding: '6px', borderRadius: '8px', display: 'flex', animation: 'pulse 1s infinite' }}>
                {anyFire ? <Flame size={24} aria-hidden="true" /> : <ShieldAlert size={24} aria-hidden="true" />}
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ ...pill('#991b1b', '#fef2f2'), fontWeight: 900, letterSpacing: '0.08em' }}>Critical SOS</span>
                  <span style={{ fontSize: '11px', color: '#fecaca', fontWeight: 600 }}>
                    {anyVoltage ? 'ISOLATE POWER TO THE AREA' : anyFire ? 'FIRE / COMBUSTION SOS' : 'PHYSICAL INSPECTION REQUIRED'}
                  </span>
                </div>
                <h3 id="emergency-title" style={{ fontSize: '18px', fontWeight: 900, margin: '3px 0 0 0', letterSpacing: '0.01em' }}>
                  {heading}
                </h3>
              </div>
            </div>
            <button
              type="button"
              onClick={onAcknowledge}
              aria-label="Acknowledge and close"
              title="Acknowledge alert"
              style={{ background: 'rgba(255, 255, 255, 0.15)', border: '1px solid rgba(255, 255, 255, 0.3)', color: '#ffffff', cursor: 'pointer', padding: '6px', borderRadius: '6px', display: 'flex' }}
            >
              <X size={20} />
            </button>
          </div>

          <div style={{ padding: '20px 24px', backgroundColor: '#fcfcfc', overflowY: 'auto' }}>
            <ul style={{ listStyle: 'none', margin: '0 0 14px', padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {poles.map((poleId) => {
                const pkt = packets[poleId];
                const voltage = emergencies.find((e) => e.poleId === poleId && e.kind === 'voltage');
                const tilt = emergencies.find((e) => e.poleId === poleId && e.kind === 'tilt');
                const fire = emergencies.find((e) => e.poleId === poleId && e.kind === 'fire');
                const signalLost = emergencies.some((e) => e.poleId === poleId && e.signalLost);
                const volts = voltage?.value ?? (typeof pkt?.voltage === 'number' && pkt.sensors?.voltage?.status !== 'NOT_CONNECTED' ? pkt.voltage : null);
                const isVoltageHazard = Boolean(voltage);
                const isTiltHazard = Boolean(tilt) || readTilt(pkt) === true;
                const hasTiltData = pkt?.is_upright !== null && pkt?.is_upright !== undefined || typeof pkt?.tilt_angle === 'number';
                const depth = waterDepth(pkt);
                const temperature = sensorValue(pkt, 'temperature');
                const mq2 = sensorValue(pkt, 'mq2');
                const mq7 = sensorValue(pkt, 'mq7');
                const fireIndex = typeof pkt?.fire_combustion_index === 'number' ? pkt.fire_combustion_index : null;
                const limit = waterLimits[poleId] ?? DEFAULT_WATER_LIMIT_CM;
                const isWaterDeep = depth !== null && depth > limit;
                const node = getNode(poleId);
                const place = addresses[poleId] ?? (node?.lat != null && node?.lng != null ? `${node.lat.toFixed(5)}, ${node.lng.toFixed(5)}` : 'Position not set');

                return (
                  <li
                    key={poleId}
                    style={{ border: '2px solid #ef4444', backgroundColor: '#fffbfb', borderRadius: '10px', padding: '16px 18px', boxShadow: '0 4px 12px rgba(220, 38, 38, 0.08)' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>{nodeLabel(poleId)}</span>
                          {node?.name && node.name !== nodeLabel(poleId) && <span style={{ fontSize: '13px', color: '#475569' }}>{node.name}</span>}
                          <span style={pill('#fee2e2', '#b91c1c')}>Critical node</span>
                          {signalLost && <span style={pill('#7f1d1d', '#fef2f2')}>Signal lost, treat as still live</span>}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', marginTop: '5px', color: '#475569', fontSize: '12px' }}>
                          <MapPin size={13} color="#64748b" style={{ flexShrink: 0 }} />
                          <span>
                            <strong style={{ color: '#1e293b' }}>Location:</strong> {place}
                          </span>
                        </div>
                      </div>
                      <button type="button" onClick={() => onNavigateToLocation(poleId)} style={{ ...actionButton, border: '1px solid #2563eb', backgroundColor: '#eff6ff', color: '#1d4ed8' }}>
                        <MapPin size={15} color="#2563eb" /> Map
                      </button>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {/* Voltage, large */}
                      <div
                        style={{
                          border: `2px solid ${isVoltageHazard ? '#ef4444' : '#cbd5e1'}`,
                          borderRadius: '10px',
                          padding: '16px 20px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          boxShadow: isVoltageHazard ? '0 4px 14px rgba(220, 38, 38, 0.18)' : 'none',
                          background: isVoltageHazard ? 'linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%)' : '#f8fafc'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                          <div style={{ backgroundColor: isVoltageHazard ? '#dc2626' : '#2563eb', color: '#ffffff', borderRadius: '10px', padding: '10px', display: 'flex', boxShadow: '0 2px 6px rgba(0,0,0,0.15)' }}>
                            <Zap size={32} aria-hidden="true" />
                          </div>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '13px', fontWeight: 800, color: isVoltageHazard ? '#991b1b' : '#334155', letterSpacing: '0.04em', textTransform: 'uppercase', lineHeight: 1 }}>
                                Surface voltage leakage
                              </span>
                              {isVoltageHazard ? (
                                <span style={{ ...pill('#dc2626', '#ffffff'), boxShadow: '0 1px 3px rgba(220,38,38,0.25)' }}>
                                  <Zap size={11} fill="#ffffff" aria-hidden="true" /> Active electrocution
                                </span>
                              ) : (
                                <span style={pill('#16a34a', '#ffffff')}>Safe</span>
                              )}
                            </div>
                            <div style={{ fontSize: '11.5px', color: isVoltageHazard ? '#b91c1c' : '#64748b', marginTop: '3px' }}>Measured on the water probe at the foot of the pole</div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', flexShrink: 0, paddingLeft: '16px' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'baseline', gap: '4px', lineHeight: 1, color: isVoltageHazard ? '#dc2626' : '#15803d', whiteSpace: 'nowrap' }}>
                            <span style={{ fontSize: '38px', fontWeight: 900, letterSpacing: '-0.03em' }}>{volts === null ? '--' : volts.toFixed(1)}</span>
                            <span style={{ fontSize: '22px', fontWeight: 800 }}>V</span>
                          </div>
                          <div style={{ fontSize: '11px', fontWeight: 800, color: isVoltageHazard ? '#991b1b' : '#15803d', marginTop: '6px', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>
                            {isVoltageHazard ? 'Critical level (>5 V)' : volts === null ? 'Not Connected' : 'No voltage'}
                          </div>
                        </div>
                      </div>

                      {/* Tilt and water */}
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                        <div style={{ backgroundColor: isTiltHazard ? '#fee2e2' : '#f8fafc', border: `1.5px solid ${isTiltHazard ? '#f87171' : '#e2e8f0'}`, borderRadius: '8px', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 800, color: '#64748b' }}>
                            <Compass size={14} color={isTiltHazard ? '#dc2626' : '#2563eb'} aria-hidden="true" /> POLE TILT ORIENTATION
                          </div>
                          <div style={{ fontSize: '14px', fontWeight: 800, color: isTiltHazard ? '#b91c1c' : '#15803d' }}>
                            {isTiltHazard ? 'TILTED / FALLEN' : hasTiltData ? 'UPRIGHT & SECURED' : 'Not Connected'}
                          </div>
                          <span style={{ fontSize: '10.5px', color: isTiltHazard ? '#dc2626' : '#64748b' }}>
                            {isTiltHazard ? 'Structural integrity breached' : hasTiltData ? 'Normal vertical alignment' : 'No tilt reading'}
                          </span>
                        </div>
                        <div style={{ backgroundColor: isWaterDeep ? '#fee2e2' : '#f8fafc', border: `1.5px solid ${isWaterDeep ? '#f87171' : '#e2e8f0'}`, borderRadius: '8px', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 800, color: '#64748b' }}>
                            <Droplets size={14} color={isWaterDeep ? '#dc2626' : '#0284c7'} aria-hidden="true" /> WATER SUBMERSION LEVEL
                          </div>
                          <div style={{ fontSize: '16px', fontWeight: 900, color: depth === null ? '#94a3b8' : isWaterDeep ? '#dc2626' : '#0284c7' }}>{depth === null ? 'Not Connected' : `${depth.toFixed(1)} cm`}</div>
                          <span style={{ fontSize: '10.5px', fontWeight: 600, color: depth === null ? '#64748b' : isWaterDeep ? '#b91c1c' : '#475569' }}>
                            {depth === null ? 'No water sensor reporting' : isWaterDeep ? `Above the ${limit} cm limit` : 'Below the flood limit'}
                          </span>
                        </div>
                      </div>
                      {fire && (
                        <div style={{ border: '2px solid #ea580c', borderRadius: '8px', padding: '12px 14px', backgroundColor: '#fff7ed' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 800, color: '#9a3412', marginBottom: '8px' }}>
                            <Flame size={15} aria-hidden="true" /> FIRE &amp; COMBUSTION READINGS
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px' }}>
                            {[
                              { label: 'Temperature', value: temperature === null ? 'Not Connected' : `${temperature.toFixed(1)}°C`, icon: <Thermometer size={14} /> },
                              { label: 'Combustible gas', value: mq2 === null ? 'Not Connected' : `${mq2.toFixed(1)} ppm`, icon: <Wind size={14} /> },
                              { label: 'Carbon monoxide', value: mq7 === null ? 'Not Connected' : `${mq7.toFixed(1)} ppm`, icon: <Wind size={14} /> },
                              { label: 'Combustion index', value: fireIndex === null ? 'Not Connected' : `${fireIndex.toFixed(1)}%`, icon: <Flame size={14} /> }
                            ].map((reading) => (
                              <div key={reading.label} style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: '#7c2d12' }}>
                                <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10px', fontWeight: 700 }}>{reading.icon}{reading.label}</span>
                                <strong style={{ fontSize: '13px' }}>{reading.value}</strong>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '16px', borderTop: '1px solid #e2e8f0', flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button type="button" onClick={onToggleMute} style={{ ...actionButton, color: audioMuted ? '#dc2626' : '#334155' }}>
                  {audioMuted ? <VolumeX size={15} color="#dc2626" /> : <Volume2 size={15} color="#2563eb" />}
                  {audioMuted ? 'Unmute alarm' : 'Mute alarm'}
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateToLocation(poles[0])}
                  style={{ ...actionButton, border: '1px solid #2563eb', backgroundColor: '#eff6ff', color: '#1d4ed8', boxShadow: '0 1px 2px rgba(37, 99, 235, 0.1)' }}
                  title="Open the first pole in this alert on the live map"
                >
                  <MapPin size={15} color="#2563eb" /> Show location on map
                </button>
              </div>
              <button
                type="button"
                onClick={onAcknowledge}
                style={{
                  ...actionButton,
                  padding: '8px 18px',
                  fontWeight: 800,
                  border: 'none',
                  backgroundColor: '#dc2626',
                  color: '#ffffff',
                  boxShadow: '0 3px 10px rgba(220, 38, 38, 0.35)',
                  letterSpacing: '0.02em',
                  textTransform: 'uppercase'
                }}
              >
                Acknowledge &amp; dismiss SOS
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
