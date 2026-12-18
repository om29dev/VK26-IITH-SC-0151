import { cleanup, configure } from '@testing-library/react';
import L from 'leaflet';
import { afterEach, vi } from 'vitest';
import { resetLayout } from '../state/nodes';

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.ResizeObserver = NoopResizeObserver;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  resetLayout();
});

// Leaflet divides by the container size, which jsdom reports as zero.
for (const [name, size] of [['clientWidth', 800], ['clientHeight', 600]] as const) {
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => size });
}

// A zoom transition still pending at unmount would fire against a removed map.
L.Map.mergeOptions({ zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false });

// jsdom has no object URLs; CSV downloads create one for a Blob.
if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:test';
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};

// Pages are lazy chunks; under coverage instrumentation the first import can take a while.
configure({ asyncUtilTimeout: 5000 });
