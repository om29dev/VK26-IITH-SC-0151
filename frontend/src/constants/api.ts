// The backend runs beside the dashboard unless VITE_API_URL says otherwise.
// When served on standard HTTP/HTTPS ports (80/443 behind Nginx/Caddy), use same-origin.
const defaultBackend =
  window.location.port === '' || window.location.port === '80' || window.location.port === '443'
    ? window.location.origin
    : `${window.location.protocol}//${window.location.hostname}:8000`;

const backend = import.meta.env.VITE_API_URL || defaultBackend;

export const API_BASE = backend.replace(/\/$/, '');
export const WS_URL = `${API_BASE.replace(/^http/, 'ws')}/ws`;
