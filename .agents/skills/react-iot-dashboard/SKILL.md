---
name: react-iot-dashboard
description: >-
  Design guidelines, component patterns, performance optimizations, and offline rules
  for building React + Vite IoT dashboards with WebSockets, Recharts, Vitest, and laboratory-grade light aesthetics.
---

# React + Vite IoT Dashboard Skill

Component architecture, state management, real-time throttling, and testing guidelines for `frontend/`.

## Design & Air-Gapped Standards

- **Light Laboratory Theme:** `#f8fafc` (`slate-50`) background, `#ffffff` cards (`border-slate-200`), `#2563eb` cobalt accents, slate typography (`#0f172a`, `#334155`, `#64748b`).
- **Offline Assets:** `@fontsource/inter` fonts and `lucide-react` icons only; zero external CDN links in `index.html` or CSS.
- **Safety Modals & Banners:** `VoltageEmergencyModal.tsx` triggers on active voltage leakage (`>5.0V`); `RealtimeIncidentsBanner.tsx` covers tilt collapse, ML anomalies, and offline timeouts.

## Reuse first

- Shared UI (`Card`, `KpiCard`, `Sparkline`, `SegmentedControl`, `ConditionPill`, `EmptyState`): `components/ui/primitives.tsx`.
- Colours and type: `theme/tokens.ts`. Backend address: `constants/api.ts` (`API_BASE`, `WS_URL`).
- Styling is plain CSS files and inline styles. Tailwind is not installed.

## Real-Time Performance & Data Integrity

- **Sliding Window & rAF Throttling:** `useWebSocketTelemetry.ts` keeps a 90-point rolling history per pole flushed via `window.requestAnimationFrame`.
- **Inactive Sensor Guard:** Render `Not Connected` whenever `sensors[key].status === "NOT_CONNECTED"` or value is `null`, never `0`.
- **Alert Workflow (`useAlerts.ts`, `AlertsTable.tsx`):** Supports `UNRESOLVED -> ASSIGNED -> IN_PROGRESS -> RESOLVED` transitions (`assignAlert`, `updateAlertStatus`, `resolveAlert`) synchronized via WebSocket (`NEW_ALERT`, `ALERT_UPDATED`, `ALERT_RESOLVED`).
- **Multi-View Impact Analysis:** Keep `DashboardOverview`, `SiteSetupView`, `CompareDashboardView`, `FleetNodesView`, `LiveMapView`, `HistoryView`, `ReportsView`, `AlertsHistoryView`, `AssistantPanel`, and `SettingsView` aligned around electrical leakage/power, ultrasonic water coupling, 6-axis IMU tilt, and Isolation Forest anomaly signals.

## Commands

```powershell
Push-Location frontend
npm run lint
npm run typecheck
npm run coverage
npm run build
Pop-Location
```
