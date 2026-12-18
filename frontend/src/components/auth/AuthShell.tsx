import React from 'react';
import { NirikshaShield } from '../brand/BrandArt';
import { MeshSchematic } from './MeshSchematic';
import './auth.css';

export type AuthScene = 'idle' | 'signin' | 'register' | 'recover' | 'granted';

/** The title block names the stage, like the sheet title on a drawing. */
const SHEET: Record<AuthScene, { title: string; number: string }> = {
  idle: { title: 'Establishing link', number: 'AX-00' },
  signin: { title: 'Operator access', number: 'AX-01' },
  register: { title: 'Commission operator', number: 'AX-02' },
  recover: { title: 'Recover access', number: 'AX-03' },
  granted: { title: 'Access granted', number: 'AX-04' }
};

const ZONES_X = ['1', '2', '3', '4', '5', '6'];
const ZONES_Y = ['A', 'B', 'C', 'D'];

export const AuthShell: React.FC<{ scene: AuthScene; children: React.ReactNode }> = ({ scene, children }) => {
  const sheet = SHEET[scene];

  return (
    <div className="ax-shell" data-scene={scene}>
      <section className="ax-plate" aria-labelledby="ax-plate-title">
        <div className="ax-plate__frame" aria-hidden="true">
          <div className="ax-plate__zones ax-plate__zones--x">
            {ZONES_X.map((zone) => (
              <span key={zone}>{zone}</span>
            ))}
          </div>
          <div className="ax-plate__zones ax-plate__zones--y">
            {ZONES_Y.map((zone) => (
              <span key={zone}>{zone}</span>
            ))}
          </div>
        </div>

        <header className="ax-plate__top">
          <div className="ax-brand">
            <NirikshaShield size={30} />
            <span className="ax-brand__name">NIRIKSHA</span>
            <span className="ax-brand__rule" aria-hidden="true" />
            <span className="ax-brand__sub">HAZARD MONITORING</span>
          </div>
          <ul className="ax-legend" aria-hidden="true">
            <li>
              <i className="ax-legend__hub" /> Root hub
            </li>
            <li>
              <i className="ax-legend__node" /> Relay pole
            </li>
            <li>
              <i className="ax-legend__link" /> Mesh link
            </li>
          </ul>
        </header>

        <div className="ax-plate__art">
          <MeshSchematic />
        </div>

        <footer className="ax-plate__bottom">
          <div className="ax-statement">
            <h2 id="ax-plate-title" className="ax-statement__title">
              Every pole on the network,{' '}
              <br />
              in plain sight.
            </h2>
            <p className="ax-statement__body">
              Water depth, leakage voltage and tilt from every relay, routed through the mesh to one live hazard picture.
            </p>
          </div>

          <dl className="ax-titleblock" aria-hidden="true">
            <div className="ax-titleblock__cell ax-titleblock__cell--wide">
              <dt>Project</dt>
              <dd>NIRIKSHA</dd>
            </div>
            <div className="ax-titleblock__cell ax-titleblock__cell--wide">
              <dt>Sheet</dt>
              <dd key={sheet.title} className="ax-titleblock__live">
                {sheet.title}
              </dd>
            </div>
            <div className="ax-titleblock__cell">
              <dt>Dwg no.</dt>
              <dd>{sheet.number}</dd>
            </div>
            <div className="ax-titleblock__cell">
              <dt>Scale</dt>
              <dd>N.T.S.</dd>
            </div>
          </dl>
        </footer>
      </section>

      <main className="ax-panel">
        <div className="ax-panel__inner">{children}</div>
        <p className="ax-panel__foot">For authorised operators of the NIRIKSHA monitoring network.</p>
      </main>
    </div>
  );
};
