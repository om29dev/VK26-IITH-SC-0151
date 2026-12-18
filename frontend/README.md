# NIRIKSHA Dashboard

React dashboard for the NIRIKSHA monitoring network.

## Stack

- React 19, TypeScript, Vite
- Tailwind CSS 4 and shared tokens in `src/theme/tokens.ts`, light theme only
- Leaflet for maps (tiles load from the internet), three.js for the 3D pole view, Recharts for charts
- Fonts from `@fontsource/inter` and icons from `lucide-react`, both bundled, no CDNs
- Sirens are generated with the Web Audio API

## Layout

```
src/
├── App.tsx              Pages, shared state and the alarm dialog
├── components/
│   ├── views/           One file per page, including Site Setup
│   ├── dashboard/       Dashboard cards
│   ├── map/             Node map, link lines and 3D inspection
│   ├── setup/           Network and node forms
│   ├── assistant/       Docked assistant panel
│   ├── alerts/, history/, reports/, compare/, fleet/, settings/, charts/, modals/
│   └── ui/              Shared cards, buttons and tables
├── state/nodes.ts       Site layout used by every page
├── hooks/               Live readings, alerts, hazards, siren, forecast status
├── utils/               wire.ts (reads backend messages), tilt and series helpers
├── constants/           Backend address, operator name, hazard limits, map settings
└── types/telemetry.ts   Shared types
e2e/                     Browser tests and a fake language model for them
```

## Rules

- Live series keep at most 100 points, and rendering is throttled with `requestAnimationFrame`.
- A sensor a node does not carry shows "Not Connected", never 0.
- Plain punctuation only in anything a person reads. A test checks this.

## Settings

Copy `.env.example` to `.env.local`. All keys are optional.

| Key | Purpose |
| :--- | :--- |
| `VITE_API_URL` | Backend address. Blank means port 8000 on the machine serving the dashboard |
| `VITE_TEAM_NAME`, `VITE_INSTITUTE_NAME` | Team card in the sidebar |

## Commands

```powershell
npm install
npm run dev          # development server
npm run lint         # warnings count as errors
npm run typecheck
npm test
npm run coverage     # at least 80% of lines, functions and statements
npm run build
npx playwright install chromium
npm run e2e          # needs PostgreSQL and the backend Python environment; port 8000 must be free
```
