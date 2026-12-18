/**
 * NIRIKSHA design tokens. Every redesigned surface pulls colours, radii and shadows
 * from here so the pages stay visually consistent.
 */
export const colors = {
  navy900: '#0a1f3a',
  navy800: '#0d2a4a',
  navy700: '#123760',
  navy600: '#18487a',
  primary: '#0f2c4f',
  primaryHover: '#163b66',
  blue: '#2563eb',
  blueSoft: '#e8f0fe',
  cyan: '#38bdf8',
  teal: '#14b8a6',
  ink: '#0f1f3a',
  text: '#1e293b',
  textMuted: '#5b6b82',
  textFaint: '#8a99ad',
  border: '#e6edf5',
  borderStrong: '#d5dfeb',
  surface: '#ffffff',
  surfaceAlt: '#f5f8fc',
  page: '#eef3f9',
  normal: '#16a34a',
  normalSoft: '#e7f7ec',
  warning: '#f59e0b',
  warningSoft: '#fff5e0',
  critical: '#e11d48',
  criticalSoft: '#ffe8ec',
  offline: '#94a3b8',
  offlineSoft: '#eef2f6'
} as const;

export const radius = {
  card: '14px',
  control: '10px',
  pill: '9999px'
} as const;

export const shadow = {
  card: '0 6px 24px rgba(15, 45, 90, 0.06), 0 1px 2px rgba(15, 45, 90, 0.04)',
  raised: '0 12px 32px rgba(15, 45, 90, 0.12)'
} as const;

/** Titles and readings. Live Map and Site Setup swap it for Barlow through --nk-display. */
export const displayFont = 'var(--nk-display)';

export type PoleCondition = 'normal' | 'warning' | 'critical' | 'offline';

export const CONDITION_STYLE: Record<PoleCondition, { label: string; color: string; soft: string }> = {
  normal: { label: 'Normal', color: colors.normal, soft: colors.normalSoft },
  warning: { label: 'Warning', color: colors.warning, soft: colors.warningSoft },
  critical: { label: 'Critical', color: colors.critical, soft: colors.criticalSoft },
  offline: { label: 'Offline', color: colors.offline, soft: colors.offlineSoft }
};
