import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Pause, Play, Radio, RotateCcw } from 'lucide-react';
import {
  SIMULATION_SCENARIOS,
  getSimulationState,
  pauseSimulation,
  resetSimulation,
  scenarioInfo,
  setSimulationScenario,
  startSimulation,
  subscribeSimulationState,
  type SimulationState
} from '../../simulation/simEngine';
import './simulationBanner.css';

export function SimulationBanner() {
  const [simState, setSimState] = useState<SimulationState>(() => getSimulationState());
  const [menuOpen, setMenuOpen] = useState(false);
  const selectRef = useRef<HTMLDivElement>(null);
  const active = scenarioInfo(simState.scenario);

  useEffect(() => subscribeSimulationState(setSimState), []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (selectRef.current && !selectRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const chooseScenario = (id: SimulationState['scenario']) => {
    setSimulationScenario(id);
    setMenuOpen(false);
  };

  return (
    <div className="nk-simbar" role="region" aria-label="Simulation controls">
      <div className="nk-simbar__intro">
        <span className="nk-simbar__badge">DEMO PREVIEW</span>
        <p className="nk-simbar__copy">
          Interactive browser preview of <strong>NIRIKSHA</strong>. Live mesh simulation &amp; hazard heuristics.
        </p>
      </div>

      <div className="nk-simbar__controls">
        <div className="nk-sim-select" ref={selectRef}>
          <button
            type="button"
            className="nk-sim-select__trigger"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            aria-controls="sim-scenario-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span className="nk-sim-dot" style={{ backgroundColor: active.color }} aria-hidden="true" />
            <span className="nk-sim-select__value">
              Scenario: <strong>{active.label}</strong>
            </span>
            <ChevronDown size={16} className={menuOpen ? 'nk-sim-select__chevron nk-sim-select__chevron--open' : 'nk-sim-select__chevron'} aria-hidden="true" />
          </button>

          {menuOpen && (
            <div id="sim-scenario-menu" className="nk-sim-menu" role="listbox" aria-label="Select hazard or sensor scenario">
              <div className="nk-sim-menu__heading">SELECT HAZARD / SENSOR SCENARIO</div>
              {SIMULATION_SCENARIOS.map((scenario) => {
                const selected = scenario.id === simState.scenario;
                return (
                  <button
                    key={scenario.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={selected ? 'nk-sim-option nk-sim-option--active' : 'nk-sim-option'}
                    onClick={() => chooseScenario(scenario.id)}
                  >
                    <span className="nk-sim-dot nk-sim-option__dot" style={{ backgroundColor: scenario.color }} aria-hidden="true" />
                    <span className="nk-sim-option__text">
                      <span className="nk-sim-option__title">
                        {scenario.label}
                        {selected && <Check size={15} aria-hidden="true" />}
                      </span>
                      <span className="nk-sim-option__desc">{scenario.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <span className={simState.running ? 'nk-sim-status nk-sim-status--running' : 'nk-sim-status'} role="status" aria-live="polite">
          <Radio size={15} aria-hidden="true" />
          {simState.running ? 'Simulation Running' : 'Simulation Paused'}
        </span>

        <button
          type="button"
          className="nk-sim-play"
          onClick={() => {
            if (simState.running) pauseSimulation();
            else startSimulation();
          }}
        >
          {simState.running ? (
            <>
              <Pause size={15} fill="currentColor" aria-hidden="true" />
              Pause Simulation
            </>
          ) : (
            <>
              <Play size={15} fill="currentColor" aria-hidden="true" />
              Play Simulation
            </>
          )}
        </button>

        <button
          type="button"
          className="nk-sim-reset"
          title="Reset simulation"
          aria-label="Reset simulation"
          onClick={resetSimulation}
        >
          <RotateCcw size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
