---
name: spatial-map-reporting
description: >-
  The Leaflet live map, Site Setup, node layout, pole selector, history, reports and CSV export.
  Use when changing maps, node placement, or reporting views.
---

# Maps, site layout and reports

Already built. Do not draw a second map or hardcode coordinates.

- One map component: `frontend/src/components/map/LeafletPoleMap.tsx` (Leaflet, online tiles from OpenStreetMap, Esri and OpenTopoMap).
- Node positions, numbers and networks come from the database through `GET /api/nodes` and `frontend/src/state/nodes.ts`; `constants/mapConfig.ts` only shapes them for the map.
- Layout editing: `components/views/SiteSetupView.tsx`, `components/setup/`, `backend/app/nodes/registry.py`, `backend/app/routers/nodes.py`.
- 3D pole inspection: `components/map/inspection/` (three.js).
- Pole selection: `components/ui/PoleSelectDropdown.tsx`. Never assume three poles.
- Reports and history: `views/ReportsView.tsx`, `views/HistoryView.tsx`; API `GET /api/telemetry/{history,series,stats,export}`.
