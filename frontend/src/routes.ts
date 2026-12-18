/** Every page has its own URL, so refresh, the back button and shared links all work. */
export type ActiveView =
  | 'dashboard'
  | 'compare'
  | 'fleet'
  | 'map'
  | 'history'
  | 'reports'
  | 'setup'
  | 'alerts'
  | 'settings'
  | 'account';

export const VIEW_PATH: Record<ActiveView, string> = {
  dashboard: '/',
  fleet: '/fleet',
  map: '/map',
  compare: '/compare',
  alerts: '/alerts',
  history: '/history',
  reports: '/reports',
  setup: '/setup',
  settings: '/settings',
  account: '/account'
};

const BY_PATH = new Map(Object.entries(VIEW_PATH).map(([view, path]) => [path, view as ActiveView]));

/** The page a pathname shows, or null for an address the dashboard does not have. */
export function viewForPath(pathname: string): ActiveView | null {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return BY_PATH.get(clean || '/') ?? null;
}

/** Query parameter that carries the selected node's uid between pages. */
export const NODE_PARAM = 'node';

export function pathFor(view: ActiveView, nodeUid?: number | null): string {
  const base = VIEW_PATH[view];
  return nodeUid === undefined || nodeUid === null ? base : `${base}?${NODE_PARAM}=${nodeUid}`;
}
