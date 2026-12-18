import React from 'react';
import { Activity, AlertTriangle, Droplets, ExternalLink, Flame, Thermometer, Wind, WifiOff, Zap } from 'lucide-react';
import type { PoleId } from '../../types/telemetry';
import { nodeLabel } from '../../state/nodes';
import { countLiveHazards, LIVE_HAZARDS_LABEL, type LiveHazard, type LiveHazardKind } from '../../hooks/liveHazards';
import { Badge } from '../ui/primitives';

const ICONS: Record<LiveHazardKind, React.ComponentType<{ size?: number }>> = {
  voltage: Zap,
  fire: Flame,
  gas: Wind,
  environment: Thermometer,
  down: AlertTriangle,
  flood: Droplets,
  ml_anomaly: Activity,
  offline: WifiOff
};

export interface LiveIncidentsCardProps {
  hazards: LiveHazard[];
  onSelectPole: (poleId: PoleId) => void;
}

/** What the sensors report right now. Shown on the dashboard and the alerts page. */
export const LiveIncidentsCard: React.FC<LiveIncidentsCardProps> = ({ hazards, onSelectPole }) => {
  if (hazards.length === 0) return null;
  const count = countLiveHazards(hazards);

  return (
    <section className="nk-card nk-section" aria-label={LIVE_HAZARDS_LABEL}>
      <div className="nk-section__head">
        <h2 className="nk-section__title">
          <span className="nk-live-dot" aria-hidden="true" />
          {LIVE_HAZARDS_LABEL}
        </h2>
        <span className="nk-muted" style={{ fontSize: '12px' }}>
          {count} {count === 1 ? 'hazard' : 'hazards'} from the latest readings
        </span>
      </div>

      <div className="nk-stack nk-stack--sm">
        {hazards.map((hazard) => {
          const Icon = ICONS[hazard.id];
          return (
            <div key={hazard.id} className={`nk-hazard nk-hazard--${hazard.severity}`}>
              <div className="nk-hazard__main">
                <span className="nk-hazard__icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <div>
                  <div className="nk-hazard__title">
                    {hazard.title}
                    <Badge tone={hazard.severity}>{hazard.severity === 'critical' ? 'Critical' : 'Warning'}</Badge>
                  </div>
                  <div className="nk-hazard__detail">{hazard.description}</div>
                </div>
              </div>
              <div className="nk-hazard__poles">
                {hazard.poles.map((p) => (
                  <button key={p} type="button" className="nk-chip-btn" onClick={() => onSelectPole(p)} title={`Open ${nodeLabel(p)}`}>
                    <span>{nodeLabel(p)}</span>
                    <ExternalLink size={11} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
