import React from 'react';
import headerBannerUrl from '../../assets/header-banner.jpg';

/** Shield emblem: house and towers above flood waves. */
export const NirikshaShield: React.FC<{ size?: number }> = ({ size = 76 }) => (
  <svg width={size} height={size * 1.08} viewBox="0 0 100 108" role="img" aria-label="NIRIKSHA emblem">
    <defs>
      <linearGradient id="nk-shield" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#2dd4bf" />
        <stop offset="100%" stopColor="#0e7490" />
      </linearGradient>
      <linearGradient id="nk-shield-inner" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#0f3d5e" />
        <stop offset="100%" stopColor="#0b2a47" />
      </linearGradient>
    </defs>
    <path d="M50 4 L92 18 V52 C92 78 72 96 50 104 C28 96 8 78 8 52 V18 Z" fill="url(#nk-shield)" />
    <path d="M50 12 L84 23.5 V52 C84 73 68 88 50 95 C32 88 16 73 16 52 V23.5 Z" fill="url(#nk-shield-inner)" />
    {/* towers */}
    <rect x="54" y="30" width="9" height="34" rx="1" fill="#5eead4" />
    <rect x="65" y="38" width="8" height="26" rx="1" fill="#2dd4bf" />
    <rect x="45" y="40" width="7" height="24" rx="1" fill="#99f6e4" />
    {[34, 40, 46, 52].map((y) => (
      <rect key={y} x="56.5" y={y} width="4" height="2.4" fill="#0f3d5e" />
    ))}
    {/* house */}
    <path d="M24 50 L38 38 L52 50 V64 H24 Z" fill="#e0fbf7" />
    <rect x="34" y="54" width="7" height="10" fill="#0f3d5e" />
    {/* waves */}
    <path d="M18 70 C26 64 34 76 42 70 S58 64 66 70 S78 76 84 70" fill="none" stroke="#5eead4" strokeWidth="4" strokeLinecap="round" />
    <path d="M22 80 C30 74 38 86 46 80 S62 74 70 80 S78 84 80 81" fill="none" stroke="#2dd4bf" strokeWidth="3.2" strokeLinecap="round" />
  </svg>
);

/** Compact banner mark beside page titles. */
export const BannerMark: React.FC<{ size?: number }> = ({ size = 72 }) => (
  <svg width={size} height={size * 0.62} viewBox="0 0 116 72" aria-hidden="true">
    <path d="M10 40 L28 24 L46 40 V52 H10 Z" fill="#1d6fd8" />
    <rect x="23" y="41" width="9" height="11" fill="#e8f0fe" />
    <rect x="52" y="16" width="12" height="36" rx="1.5" fill="#0f2c4f" />
    <rect x="67" y="6" width="13" height="46" rx="1.5" fill="#1d6fd8" />
    <rect x="83" y="22" width="11" height="30" rx="1.5" fill="#0f2c4f" />
    {[12, 20, 28, 36].map((y) => (
      <rect key={y} x="70.5" y={y} width="6" height="3" fill="#e8f0fe" />
    ))}
    <path d="M2 58 C14 50 26 66 40 58 S66 50 80 58 S104 66 114 58" fill="none" stroke="#14b8a6" strokeWidth="5" strokeLinecap="round" />
    <path d="M8 68 C20 61 32 74 46 67 S72 61 86 67 S104 72 110 68" fill="none" stroke="#38bdf8" strokeWidth="4" strokeLinecap="round" />
  </svg>
);

/** Decorative heritage skyline banner spanning the top bar. */
export const SkylineArt: React.FC = () => (
  <img
    src={headerBannerUrl}
    alt=""
    aria-hidden="true"
    className="nk-banner-art"
  />
);

/** Small campus illustration for the team card in the sidebar. */
export const CampusArt: React.FC = () => (
  <svg viewBox="0 0 180 72" width="100%" height="64" aria-hidden="true" preserveAspectRatio="xMidYMax meet">
    <defs>
      <linearGradient id="nk-campus" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#c9d9ea" />
        <stop offset="100%" stopColor="#8fa9c4" />
      </linearGradient>
    </defs>
    <g fill="url(#nk-campus)" opacity="0.85">
      <rect x="30" y="38" width="120" height="30" />
      <rect x="76" y="16" width="28" height="24" />
      <path d="M76 16 Q90 0 104 16 Z" />
      {[38, 56, 116, 134].map((x) => (
        <g key={x}>
          <rect x={x} y="28" width="10" height="12" />
          <path d={`M${x} 28 Q${x + 5} 20 ${x + 10} 28 Z`} />
        </g>
      ))}
    </g>
    <g fill="#3d5f85" opacity="0.6">
      {Array.from({ length: 9 }, (_, i) => 36 + i * 13).map((x) => (
        <path key={x} d={`M${x} 68 V58 Q${x + 4} 52 ${x + 8} 58 V68 Z`} />
      ))}
    </g>
    <ellipse cx="14" cy="62" rx="16" ry="10" fill="#4b7a66" opacity="0.5" />
    <ellipse cx="168" cy="62" rx="16" ry="10" fill="#4b7a66" opacity="0.5" />
  </svg>
);
