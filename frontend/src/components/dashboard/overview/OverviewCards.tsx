import React, { useEffect, useState } from 'react';
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from 'recharts';
import { AlertTriangle, Info, ArrowRight, Waves, X, Clock, TrendingUp, BarChart3, HeartPulse, Cpu, Database, Radio, BellOff, Activity, Zap } from 'lucide-react';
import { apiFetch } from '../../../api/client';
import type { PersistentAlert } from '../../../types/telemetry';
import { Card, SignalBars, EmptyState, SegmentedControl } from '../../ui/primitives';
import { colors } from '../../../theme/tokens';
import { nodeLabel, useNodes } from '../../../state/nodes';


/* ------------------------------------------------------------ Recent alerts */

const SEVERITY = {
  critical: { label: 'Critical', color: colors.critical, soft: '#ffe4e8', icon: AlertTriangle },
  warning: { label: 'Warning', color: colors.warning, soft: '#fff1d6', icon: AlertTriangle },
  info: { label: 'Info', color: colors.blue, soft: '#e3edff', icon: Info }
} as const;

const formatTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
};

export const RecentAlertsCard: React.FC<{ alerts: PersistentAlert[]; onViewAll: () => void; databaseOk?: boolean | null }> = ({ alerts, onViewAll, databaseOk = true }) => {
  useNodes(); // labels follow renumbering
  const recent = alerts
    .filter((a) => a.status !== 'RESOLVED')
    .sort((a, b) => Date.parse(b.triggered_at) - Date.parse(a.triggered_at))
    .slice(0, 3);
  return (
    <Card
      title="Recent Alerts"
      action={
        <button type="button" className="nk-link" onClick={onViewAll}>
          View All <ArrowRight size={14} />
        </button>
      }
      padding="18px 18px 14px"
    >
      {recent.length === 0 ? (
        databaseOk === false ? (
          <EmptyState icon={<BellOff size={20} />} title="Alert log unavailable" detail="The database is offline, so logged alerts cannot be read. Live hazards above still come from the sensors." minHeight={120} />
        ) : (
          <EmptyState icon={<BellOff size={20} />} title="No alerts recorded" detail="Hazard alerts appear here when the backend raises them." minHeight={120} />
        )
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }}>
          {recent.map((a, idx) => {
            const sev = SEVERITY[a.severity] ?? SEVERITY.info;
            const Icon = sev.icon;
            return (
              <li key={a.id} style={{ display: 'flex', gap: '12px', padding: '10px 0', borderTop: idx ? `1px solid ${colors.border}` : 'none' }}>
                <span style={{ width: '34px', height: '34px', borderRadius: '50%', backgroundColor: sev.soft, color: sev.color, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <Icon size={17} fill={a.severity === 'info' ? 'none' : sev.color} color={a.severity === 'info' ? sev.color : '#ffffff'} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ fontSize: '13.5px', fontWeight: 700, color: colors.ink }}>
                      {nodeLabel(a.pole_id)}, {sev.label.toLowerCase()}
                    </span>
                    <span style={{ fontSize: '12px', color: colors.textMuted, whiteSpace: 'nowrap' }}>{formatTime(a.triggered_at)}</span>
                  </div>
                  <div style={{ fontSize: '12.5px', color: colors.text, marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.description}>
                    {a.title}
                    {a.trigger_value !== null && a.trigger_value !== undefined ? `: ${a.trigger_value} ${a.unit}` : ''}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
};

/* ------------------------------------------------------------ System status */

interface SystemStatusCardProps {
  sensorsOk: boolean;
  sensorsDetail: string;
  databaseOk: boolean | null;
  streamOk: boolean;
  healthy?: number;
  warning?: number;
  offline?: number;
}

export const SystemStatusCard: React.FC<SystemStatusCardProps> = ({
  sensorsOk,
  sensorsDetail,
  databaseOk,
  streamOk,
  healthy = 0,
  warning = 0,
  offline = 0
}) => {
  const rows = [
    { label: 'Sensors', icon: Cpu, ok: sensorsOk, detail: sensorsDetail },
    { label: 'Database', icon: Database, ok: databaseOk === true, detail: databaseOk === null ? 'Status unknown' : databaseOk ? 'PostgreSQL connected' : 'PostgreSQL not connected' },
    { label: 'Live Stream', icon: Radio, ok: streamOk, detail: streamOk ? 'WebSocket connected' : 'WebSocket disconnected' }
  ];
  const issues = rows.filter((r) => !r.ok).length;
  const totalNodes = healthy + warning + offline;
  const aliveNodes = healthy + warning;
  const pieData = [
    { name: 'Healthy', value: healthy, color: colors.normal },
    { name: 'Warning', value: warning, color: colors.warning },
    { name: 'Offline', value: offline, color: '#cbd5e1' }
  ].filter((d) => d.value > 0);

  return (
    <Card title="System Status" padding="16px 18px">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', paddingBottom: '12px', borderBottom: `1px solid ${colors.border}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13.5px', fontWeight: 700, color: colors.ink }}>
          <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: issues ? colors.warning : colors.normal }} />
          {issues ? `${issues} of 3 Systems Degraded` : 'All Systems Online'}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '18px' }}>
          {rows.map(({ label, icon: Icon, ok, detail }) => (
            <div key={label} title={detail} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', color: colors.text }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                <Icon size={14} color={ok ? colors.blue : colors.textMuted} />
                {label}
              </span>
              <SignalBars ok={ok} title={`${label}: ${detail}`} />
            </div>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '18px', paddingTop: '14px', flex: 1 }}>
        <div style={{ width: '112px', height: '112px', position: 'relative', flexShrink: 0 }}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={pieData.length ? pieData : [{ name: 'No nodes', value: 1, color: '#e2e8f0' }]}
                dataKey="value"
                innerRadius={34}
                outerRadius={50}
                paddingAngle={pieData.length > 1 ? 3 : 0}
                stroke="none"
                isAnimationActive={false}
              >
                {(pieData.length ? pieData : [{ name: 'No nodes', value: 1, color: '#e2e8f0' }]).map((entry) => (
                  <Cell key={entry.name} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip formatter={(v, name) => [`${v} nodes`, String(name)]} contentStyle={{ borderRadius: '6px', border: `1px solid ${colors.border}`, fontSize: '12px' }} />
            </PieChart>
          </ResponsiveContainer>
          <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
            <span style={{ fontSize: '16px', fontWeight: 700, color: colors.ink, lineHeight: 1.1 }}>{aliveNodes}/{totalNodes}</span>
            <span style={{ fontSize: '10.5px', color: colors.textMuted }}>Alive</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: '12.5px', fontWeight: 600, color: colors.ink }}>Node Health Breakdown</div>
          {[
            { label: 'Healthy', count: healthy, color: colors.normal },
            { label: 'Warning', count: warning, color: colors.warning },
            { label: 'Offline', count: offline, color: '#94a3b8' }
          ].map((item) => (
            <div key={item.label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '12.5px', color: colors.text }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                <span style={{ width: '9px', height: '9px', borderRadius: '50%', backgroundColor: item.color }} />
                {item.label}
              </span>
              <strong style={{ color: colors.ink }}>{item.count}</strong>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
};

/* --------------------------------------------------------- Analytics overview */

interface Evaluation {
  threshold_cm: number;
  crossings_scored: number;
  crossings_warned: number;
  detection_rate: number | null;
  warning_episodes: number;
  false_warning_episodes: number;
  false_warning_ratio: number | null;
  median_lead_time_minutes: number | null;
  detection_rate_change_points: number | null;
  source: string;
}

interface PoleStatSummary {
  sample_count: number;
  water_depth?: { max: number | null };
  voltage?: { max: number | null };
}

interface TelemetryStatsResponse {
  poles: Record<string, PoleStatSummary>;
  sample_count: number;
}

interface AlertSummaryResponse {
  total: number;
  open: number;
  database_connected?: boolean;
}

type AnalyticsMode = 'live' | 'benchmark';

const pct = (v: number | null) => (v === null ? 'No data' : `${(v * 100).toFixed(v * 100 % 1 === 0 ? 0 : 1)}%`);

const maxOrNull = (values: Array<number | null | undefined>): number | null => {
  let best: number | null = null;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && (best === null || v > best)) {
      best = v;
    }
  }
  return best;
};

export const AnalyticsOverviewCard: React.FC<{ databaseOk?: boolean | null }> = ({ databaseOk = true }) => {
  const [mode, setMode] = useState<AnalyticsMode>('live');
  const [liveStats, setLiveStats] = useState<TelemetryStatsResponse | null>(null);
  const [alertSummary, setAlertSummary] = useState<AlertSummaryResponse | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'live') return;
    let cancelled = false;

    const loadLive = async () => {
      const sinceMs = Date.now() - 24 * 60 * 60 * 1000;
      const sinceEpoch = Math.floor(sinceMs / 1000);
      const sinceIso = new Date(sinceMs).toISOString();
      try {
        const [statsRes, alertsRes] = await Promise.all([
          apiFetch(`/api/telemetry/stats?since_timestamp=${sinceEpoch}`),
          apiFetch(`/api/alerts/summary?start=${encodeURIComponent(sinceIso)}`)
        ]);
        if (cancelled) return;
        if (!statsRes.ok || !alertsRes.ok) {
          setLiveError('Live analytics unavailable');
          return;
        }
        const [statsJson, alertsJson]: [TelemetryStatsResponse, AlertSummaryResponse] = await Promise.all([
          statsRes.json(),
          alertsRes.json()
        ]);
        if (cancelled) return;
        if (alertsJson.database_connected === false) {
          setLiveStats(null);
          setAlertSummary(null);
          setLiveError('PostgreSQL is offline');
          return;
        }
        if (typeof statsJson?.sample_count !== 'number' || !statsJson?.poles || typeof statsJson.poles !== 'object' || typeof alertsJson?.total !== 'number') {
          setLiveStats(null);
          setAlertSummary(null);
          setLiveError('Live analytics unavailable');
          return;
        }
        setLiveStats(statsJson);
        setAlertSummary(alertsJson);
        setLiveError(null);
      } catch {
        if (!cancelled) setLiveError('Backend unreachable');
      }
    };

    void loadLive();
    const timer = window.setInterval(() => {
      void loadLive();
    }, 15_000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [mode]);

  useEffect(() => {
    if (mode !== 'benchmark' || evaluation !== null) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/forecast/evaluation?threshold_cm=10`);
        const json = await res.json();
        if (cancelled) return;
        if (res.ok) {
          setEvaluation(json);
          setEvalError(null);
        } else {
          setEvalError(typeof json.detail === 'string' ? json.detail : 'Evaluation unavailable');
        }
      } catch {
        if (!cancelled) setEvalError('Backend unreachable');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, evaluation]);

  const poleEntries = liveStats?.poles ? Object.values(liveStats.poles) : [];
  const activeNodes = poleEntries.filter((p) => (p?.sample_count ?? 0) > 0).length;
  const peakDepth = maxOrNull(poleEntries.map((p) => p?.water_depth?.max));
  const peakVoltage = maxOrNull(poleEntries.map((p) => p?.voltage?.max));

  const liveTiles =
    liveStats && alertSummary
      ? [
          {
            icon: Activity,
            color: colors.blue,
            label: 'Readings (24h)',
            value: (liveStats.sample_count ?? 0).toLocaleString(),
            sub: (liveStats.sample_count ?? 0) > 0 ? `${activeNodes} ${activeNodes === 1 ? 'node' : 'nodes'} reporting` : 'No readings yet',
            valueColor: undefined
          },
          {
            icon: Waves,
            color: colors.blue,
            label: 'Peak Water Depth',
            value: peakDepth === null ? 'No data' : `${peakDepth.toFixed(1)} cm`,
            sub: '24h maximum',
            valueColor: undefined
          },
          {
            icon: Zap,
            color: peakVoltage !== null && peakVoltage > 5 ? colors.critical : colors.blue,
            label: 'Peak Voltage',
            value: peakVoltage === null ? 'No data' : `${peakVoltage.toFixed(2)} V`,
            sub: peakVoltage !== null && peakVoltage > 5 ? 'Above 5 V limit' : '24h maximum',
            valueColor: peakVoltage !== null && peakVoltage > 5 ? colors.critical : undefined
          },
          {
            icon: AlertTriangle,
            color: (alertSummary.open ?? 0) > 0 ? colors.critical : colors.normal,
            label: 'Alerts (24h)',
            value: String(alertSummary.total ?? 0),
            sub: (alertSummary.open ?? 0) > 0 ? `${alertSummary.open} open` : (alertSummary.total ?? 0) > 0 ? 'All resolved' : 'None in 24h',
            valueColor: (alertSummary.open ?? 0) > 0 ? colors.critical : undefined
          }
        ]
      : [];

  const benchmarkTiles = evaluation
    ? [
        { icon: Waves, color: colors.blue, label: `Total Crossings (${evaluation.threshold_cm} cm)`, value: `${evaluation.crossings_warned} / ${evaluation.crossings_scored}`, sub: `(${pct(evaluation.detection_rate)} warned)`, valueColor: undefined },
        { icon: X, color: colors.critical, label: 'False Warnings', value: `${evaluation.false_warning_episodes} / ${evaluation.warning_episodes}`, sub: `(${pct(evaluation.false_warning_ratio)})`, valueColor: undefined },
        { icon: Clock, color: colors.blue, label: 'Median Lead Time', value: evaluation.median_lead_time_minutes === null ? 'No data' : `${Math.round(evaluation.median_lead_time_minutes)} min`, sub: 'warned crossings', valueColor: undefined },
        {
          icon: TrendingUp,
          color: colors.normal,
          label: 'Improvement (vs old model)',
          value: evaluation.detection_rate_change_points === null ? 'No data' : `${evaluation.detection_rate_change_points > 0 ? '+' : ''}${evaluation.detection_rate_change_points} pts`,
          sub: 'detection rate',
          valueColor: colors.normal
        }
      ]
    : [];

  const tiles = mode === 'live' ? liveTiles : benchmarkTiles;
  const isDbOffline = mode === 'live' && databaseOk === false;

  return (
    <Card
      title="Analytics Overview"
      icon={<BarChart3 size={20} />}
      action={
        <SegmentedControl
          ariaLabel="Analytics mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'live', label: 'Live 24h' },
            { value: 'benchmark', label: 'Model Audit' }
          ]}
        />
      }
    >
      {isDbOffline ? (
        <EmptyState title="Live site analytics unavailable" detail="PostgreSQL is offline. Historical aggregates will appear when the database reconnects." minHeight={120} />
      ) : tiles.length === 0 ? (
        <EmptyState
          title={mode === 'live' ? 'Live site analytics unavailable' : 'Forecast evaluation unavailable'}
          detail={(mode === 'live' ? liveError : evalError) ?? 'Loading'}
          minHeight={120}
        />
      ) : (
        <div className="nk-analytics-grid" style={{ flex: 1, alignItems: 'center' }}>
          {tiles.map(({ icon: Icon, color, label, value, sub, valueColor }) => (
            <div key={label} style={{ textAlign: 'center', padding: '6px 6px', minWidth: 0 }}>
              <Icon size={26} color={color} strokeWidth={2.2} />
              <div style={{ fontSize: '12.5px', color: colors.text, margin: '6px 0', lineHeight: 1.35 }}>{label}</div>
              <div style={{ fontSize: 'clamp(17px, 1.45vw, 22px)', fontWeight: 800, color: valueColor ?? colors.ink, letterSpacing: '-0.02em', whiteSpace: 'nowrap' }}>{value}</div>
              <div style={{ fontSize: '12.5px', color: colors.textMuted, marginTop: '2px' }}>{sub}</div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
};

/* ------------------------------------------------------------- Sensor health */

export const SensorHealthCard: React.FC<{ healthy: number; warning: number; offline: number }> = ({ healthy, warning, offline }) => {
  const total = healthy + warning + offline;
  const healthPct = total ? Math.round((healthy / total) * 100) : 0;
  const r = 52;
  const c = 2 * Math.PI * r;
  const segments = [
    { n: healthy, color: '#22c55e' },
    { n: warning, color: colors.warning },
    { n: offline, color: colors.offline }
  ];
  let offset = 0;
  return (
    <Card
      title="Sensor Health"
      icon={<HeartPulse size={20} />}
      action={
        <span title="Per node: Healthy = reporting with no hazard; Warning = reporting with a warning or critical condition; Offline = no telemetry." style={{ display: 'inline-flex', color: colors.textMuted }}>
          <Info size={17} />
        </span>
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '18px', flexWrap: 'wrap', flex: 1 }}>
        <div style={{ position: 'relative', width: '132px', height: '132px' }}>
          <svg width="132" height="132" viewBox="0 0 132 132" style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
            <circle cx="66" cy="66" r={r} fill="none" stroke="#edf1f6" strokeWidth="13" />
            {total > 0 &&
              segments.map((s) => {
                const len = (s.n / total) * c;
                const el = <circle key={s.color} cx="66" cy="66" r={r} fill="none" stroke={s.color} strokeWidth="13" strokeDasharray={`${len} ${c}`} strokeDashoffset={-offset} />;
                offset += len;
                return s.n > 0 ? el : null;
              })}
          </svg>
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '26px', fontWeight: 800, color: colors.ink }}>
            {total ? `${healthPct}%` : 'No data'}
          </div>
        </div>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '13px', color: colors.text, minWidth: '110px' }}>
          {[
            { label: 'Healthy', n: healthy, color: '#22c55e' },
            { label: 'Warning', n: warning, color: colors.warning },
            { label: 'Offline', n: offline, color: colors.offline }
          ].map((row) => (
            <li key={row.label} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: row.color }} />
              <span style={{ flex: 1 }}>{row.label}</span>
              <strong style={{ color: colors.ink }}>{row.n}</strong>
            </li>
          ))}
        </ul>
      </div>
      <div style={{ textAlign: 'center', fontSize: '16px', fontWeight: 700, color: colors.ink, marginTop: '6px' }}>
        {total === 0 ? 'No Nodes' : healthy === total ? 'Healthy' : offline === total ? 'All Offline' : 'Needs Attention'}
      </div>
    </Card>
  );
};
