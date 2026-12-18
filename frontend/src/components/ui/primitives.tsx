import React, { useId } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import { CONDITION_STYLE, colors, type PoleCondition } from '../../theme/tokens';

/* ------------------------------------------------------------------ Card */

interface CardProps {
  title?: React.ReactNode;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  padding?: string;
  style?: React.CSSProperties;
  bodyStyle?: React.CSSProperties;
  ariaLabel?: string;
}

export const Card: React.FC<CardProps> = ({ title, icon, action, children, padding = '20px 22px', style, bodyStyle, ariaLabel }) => (
  <section className="nk-card" aria-label={ariaLabel} style={{ padding, display: 'flex', flexDirection: 'column', ...style }}>
    {(title || action) && (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '14px' }}>
        <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: 0, fontSize: '17px', fontWeight: 700, color: colors.ink, letterSpacing: '-0.01em' }}>
          {icon && <span style={{ display: 'inline-flex', color: colors.ink }}>{icon}</span>}
          {title}
        </h2>
        {action}
      </div>
    )}
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', ...bodyStyle }}>{children}</div>
  </section>
);

/* ------------------------------------------------------------- Sparkline */

interface SparklineProps {
  values: number[];
  color: string;
  width?: number;
  height?: number;
}

/** Smooth area sparkline. Renders nothing until two samples exist. */
export const Sparkline: React.FC<SparklineProps> = ({ values, color, width = 150, height = 52 }) => {
  const gradientId = useId();
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [
    (i / (values.length - 1)) * width,
    height - 4 - ((v - min) / span) * (height - 10)
  ]);
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const cx = (x0 + x1) / 2;
    d += ` C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`;
  }
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" style={{ display: 'block', overflow: 'visible' }}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d} L ${width} ${height} L 0 ${height} Z`} fill={`url(#${gradientId})`} />
      <path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
};

/* -------------------------------------------------------------- KPI card */

interface KpiCardProps {
  label: string;
  value: React.ReactNode;
  unit?: string;
  delta?: { value: number; format?: (v: number) => string; goodWhenUp?: boolean; title?: string } | null;
  note?: React.ReactNode;
  spark: number[];
  sparkColor: string;
  /** Colours the figure when it needs attention */
  alarm?: boolean;
}

export const KpiCard: React.FC<KpiCardProps> = ({ label, value, unit, delta, note, spark, sparkColor, alarm }) => {
  let deltaNode: React.ReactNode = null;
  if (delta) {
    const up = delta.value > 0;
    const flat = delta.value === 0;
    const good = flat ? true : up === (delta.goodWhenUp ?? true);
    const color = flat ? colors.textMuted : good ? colors.normal : colors.critical;
    const Icon = flat ? Minus : up ? ArrowUp : ArrowDown;
    const text = (delta.format ?? ((v: number) => `${v > 0 ? '+' : ''}${v}`))(delta.value);
    deltaNode = (
      <span title={delta.title} style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', fontSize: '14px', fontWeight: 600, color }}>
        <Icon size={15} strokeWidth={2.6} />
        {text}
      </span>
    );
  }
  return (
    <div className="nk-kpi">
      <div className="nk-kpi__label">{label}</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap', position: 'relative', zIndex: 1 }}>
        <span className="nk-kpi__value" style={alarm ? { color: colors.critical } : undefined}>
          {value}
          {unit && <span style={{ fontSize: '20px', marginLeft: '3px' }}>{unit}</span>}
        </span>
        {deltaNode}
        {note && <span style={{ fontSize: '12.5px', color: colors.textMuted }}>{note}</span>}
      </div>
      {/* Sits behind the text so a trend never squeezes the label and figure */}
      <div style={{ position: 'absolute', right: '10px', bottom: '6px', opacity: 0.45, pointerEvents: 'none' }}>
        <Sparkline values={spark} color={sparkColor} width={96} height={36} />
      </div>
    </div>
  );
};

/* ------------------------------------------------------ Segmented control */

interface SegmentedProps<T extends string> {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}

export const SegmentedControl = <T extends string>({ options, value, onChange, ariaLabel }: SegmentedProps<T>) => (
  <div role="tablist" aria-label={ariaLabel} style={{ display: 'inline-flex', gap: '4px', padding: '3px', borderRadius: '9999px', backgroundColor: colors.surfaceAlt }}>
    {options.map((o) => {
      const active = o.value === value;
      return (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={active}
          onClick={() => onChange(o.value)}
          style={{
            border: 'none',
            cursor: 'pointer',
            padding: '5px 14px',
            borderRadius: '9999px',
            fontSize: '13px',
            fontWeight: 600,
            backgroundColor: active ? colors.primary : 'transparent',
            color: active ? '#ffffff' : colors.textMuted
          }}
        >
          {o.label}
        </button>
      );
    })}
  </div>
);

/* ------------------------------------------------------------ Signal bars */

export const SignalBars: React.FC<{ ok: boolean; title?: string }> = ({ ok, title }) => (
  <span title={title} aria-label={title} style={{ display: 'inline-flex', alignItems: 'flex-end', gap: '2px', height: '16px' }}>
    {[6, 9, 12, 16].map((h, i) => (
      <span key={h} style={{ width: '4px', height: `${h}px`, borderRadius: '1px', backgroundColor: ok ? colors.normal : i === 0 ? colors.critical : '#d7dee8' }} />
    ))}
  </span>
);

/* ----------------------------------------------------------- Status pill */

export const ConditionPill: React.FC<{ condition: PoleCondition; label?: string }> = ({ condition, label }) => {
  const s = CONDITION_STYLE[condition];
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 10px', borderRadius: '9999px', backgroundColor: s.soft, color: s.color, fontSize: '12.5px', fontWeight: 700 }}>
      <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: s.color }} />
      {label ?? s.label}
    </span>
  );
};

/* ------------------------------------------------------------ Empty state */

export const EmptyState: React.FC<{ icon?: React.ReactNode; title: string; detail?: string; minHeight?: number }> = ({ icon, title, detail, minHeight = 140 }) => (
  <div style={{ minHeight, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: '6px', padding: '12px', borderRadius: '8px', backgroundColor: colors.surfaceAlt, color: colors.textMuted }}>
    {icon}
    <div style={{ fontSize: '13.5px', fontWeight: 600, color: colors.text }}>{title}</div>
    {detail && <div style={{ fontSize: '12px', maxWidth: '320px' }}>{detail}</div>}
  </div>
);

/* ---------------------------------------------------------------- Button */

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'success';

const BUTTON_CLASS: Record<ButtonVariant, string> = {
  primary: 'nk-btn nk-btn--md',
  secondary: 'nk-btn-secondary',
  danger: 'nk-btn-danger-outline',
  success: 'nk-btn-success-outline'
};

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  icon?: React.ReactNode;
}

export const Button: React.FC<ButtonProps> = ({ variant = 'secondary', icon, className, children, type = 'button', ...rest }) => (
  <button type={type} className={clsx(BUTTON_CLASS[variant], className)} {...rest}>
    {icon}
    {children}
  </button>
);

/* ----------------------------------------------------------------- Badge */

export type Tone = 'critical' | 'warning' | 'normal' | 'info' | 'neutral';

/** A short status label. The text always carries the meaning; colour only repeats it. */
export const Badge: React.FC<{ tone?: Tone; icon?: React.ReactNode; children: React.ReactNode; title?: string; className?: string }> = ({ tone = 'neutral', icon, children, title, className }) => (
  <span className={clsx('nk-badge', `nk-badge--${tone}`, className)} title={title}>
    {icon}
    {children}
  </span>
);

/* ------------------------------------------------------------- Stat tile */

export const StatTile: React.FC<{ label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: Tone }> = ({ label, value, hint, tone = 'neutral' }) => (
  <div className={clsx('nk-card nk-stat', `nk-stat--${tone}`)}>
    <div className="nk-stat__label">{label}</div>
    <div className="nk-stat__value">{value}</div>
    {hint && <div className="nk-stat__hint">{hint}</div>}
  </div>
);

/* --------------------------------------------------------------- Callout */

export const Callout: React.FC<{ tone?: 'critical' | 'warning' | 'info'; icon?: React.ReactNode; children: React.ReactNode; role?: 'alert' | 'status' }> = ({ tone = 'info', icon, children, role = 'status' }) => (
  <div className={clsx('nk-callout', `nk-callout--${tone}`)} role={role}>
    {icon}
    <div>{children}</div>
  </div>
);
