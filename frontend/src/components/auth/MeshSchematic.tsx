import React from 'react';

/**
 * The drawing behind the sign-in screen: relay poles reporting into a root hub,
 * laid over survey contours. It is illustration only and carries no readings.
 * Which parts move is decided in auth.css from the shell's data-scene.
 */

type Point = readonly [number, number];

const HUB: Point = [452, 322];
const NODES = {
  r1: [268, 214],
  r2: [402, 160],
  r3: [578, 188],
  r4: [664, 318],
  r5: [604, 470],
  r6: [432, 500],
  r7: [262, 424],
  r8: [170, 304]
} as const satisfies Record<string, Point>;
const NEW_NODE: Point = [128, 520];

type NodeId = keyof typeof NODES;
const at = (id: NodeId | 'hub') => (id === 'hub' ? HUB : NODES[id]);

const LINKS: [NodeId | 'hub', NodeId | 'hub'][] = [
  ['r1', 'r2'], ['r2', 'hub'], ['r2', 'r3'], ['r3', 'hub'], ['r3', 'r4'], ['r4', 'hub'], ['r4', 'r5'],
  ['r5', 'r6'], ['r6', 'hub'], ['r6', 'r7'], ['r7', 'hub'], ['r7', 'r8'], ['r8', 'r1'], ['r1', 'hub']
];

const polyline = (...points: Point[]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');

/** Packets hop relay to relay and end at the hub, as the firmware routes them. */
const ROUTES = [
  polyline(NODES.r8, NODES.r1, HUB),
  polyline(NODES.r5, NODES.r4, HUB),
  polyline(NODES.r7, NODES.r6, HUB),
  polyline(NODES.r3, HUB),
  polyline(NODES.r2, HUB)
];

const NEW_ROUTE = polyline(NEW_NODE, NODES.r7, HUB);
const ALT_ROUTE = polyline(NODES.r1, NODES.r8, NODES.r7, HUB);

const CONTOUR = 'M -60 -10 C -55 -50 10 -62 45 -40 C 80 -18 72 30 36 48 C 0 66 -50 56 -62 26 C -70 8 -64 2 -60 -10 Z';
const RIDGE = 'M -40 -6 C -36 -34 8 -40 30 -26 C 52 -12 48 20 22 32 C -4 42 -34 36 -42 16 C -46 6 -43 2 -40 -6 Z';

const LABELS: { id: NodeId; text: string; dx: number; dy: number }[] = [
  { id: 'r2', text: 'N-02', dx: 12, dy: -10 },
  { id: 'r4', text: 'N-04', dx: 12, dy: 4 },
  { id: 'r8', text: 'N-08', dx: -42, dy: -12 }
];

export const MeshSchematic: React.FC = () => (
  <svg className="ax-mesh" viewBox="60 110 680 460" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
    <g className="ax-mesh__contours">
      {[1, 1.55, 2.15, 2.8, 3.5].map((scale) => (
        <path key={scale} d={CONTOUR} transform={`translate(330 352) scale(${scale})`} vectorEffect="non-scaling-stroke" />
      ))}
      {[1, 1.6, 2.3].map((scale) => (
        <path key={`ridge-${scale}`} d={RIDGE} transform={`translate(630 196) scale(${scale})`} vectorEffect="non-scaling-stroke" />
      ))}
    </g>

    {/* Survey crosshairs: a nod to the site-setup coordinates without naming any */}
    <g className="ax-mesh__survey">
      <path d="M452 140 V 560" />
      <path d="M80 322 H 720" />
      <circle cx={HUB[0]} cy={HUB[1]} r={118} />
    </g>

    <g className="ax-mesh__links">
      {LINKS.map(([a, b]) => {
        const [x1, y1] = at(a);
        const [x2, y2] = at(b);
        return <line key={`${a}-${b}`} className={`ax-link ax-link--${a}-${b}`} x1={x1} y1={y1} x2={x2} y2={y2} />;
      })}
    </g>

    <path className="ax-route-alt" d={ALT_ROUTE} />
    <path className="ax-route-new" d={NEW_ROUTE} pathLength={100} />

    <g className="ax-mesh__pulses">
      {ROUTES.map((d, i) => (
        <path key={d} className={`ax-pulse ax-pulse--${i + 1}`} d={d} pathLength={100} />
      ))}
      <path className="ax-pulse ax-pulse--new" d={NEW_ROUTE} pathLength={100} />
    </g>

    <g className="ax-mesh__nodes">
      {(Object.keys(NODES) as NodeId[]).map((id) => (
        <g key={id} className="ax-node" transform={`translate(${NODES[id][0]} ${NODES[id][1]})`}>
          <circle r={7} />
          <circle className="ax-node__core" r={2.2} />
        </g>
      ))}
      {LABELS.map(({ id, text, dx, dy }) => (
        <text key={id} className="ax-mesh__label" x={NODES[id][0] + dx} y={NODES[id][1] + dy}>
          {text}
        </text>
      ))}
    </g>

    <g className="ax-node ax-node--new" transform={`translate(${NEW_NODE[0]} ${NEW_NODE[1]})`}>
      <circle className="ax-node__halo" r={16} />
      <circle r={7} />
      <circle className="ax-node__core" r={2.2} />
      <text className="ax-mesh__label ax-mesh__label--accent" x={14} y={22}>
        NEW OPERATOR
      </text>
    </g>

    <g className="ax-hub" transform={`translate(${HUB[0]} ${HUB[1]})`}>
      <circle className="ax-hub__orbit" r={30} />
      <circle className="ax-hub__ring" r={15} />
      <rect className="ax-hub__core" x={-6} y={-6} width={12} height={12} rx={1.5} />
      <text className="ax-mesh__label ax-mesh__label--hub" x={24} y={-22}>
        ROOT HUB
      </text>
    </g>
  </svg>
);
