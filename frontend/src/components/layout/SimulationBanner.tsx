import { useEffect, useState } from 'react';
import { Play, Pause, RotateCcw, Radio } from 'lucide-react';
import {
  getSimulationState,
  pauseSimulation,
  resetSimulation,
  setSimulationScenario,
  startSimulation,
  subscribeSimulationState,
  type SimulationScenario,
  type SimulationState,
} from '../../simulation/simEngine';

const SCENARIO_LABELS: Record<SimulationScenario, string> = {
  normal: 'Normal Operation',
  flood: 'Monsoon Flood Surge',
  voltage_leak: 'Voltage Leak & Electrocution Risk',
  pole_tilt: 'Structural Tilt / Pole Collapse',
};

export function SimulationBanner() {
  const [simState, setSimState] = useState<SimulationState>(() => getSimulationState());
  const branchName = import.meta.env.VITE_SIMULATION_BRANCH || 'gh-pages';

  useEffect(() => {
    return subscribeSimulationState(setSimState);
  }, []);

  return (
    <div
      role="region"
      aria-label="Simulation controls"
      className="w-full bg-white border-b border-slate-200 px-4 py-2 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700 shadow-sm z-50"
    >
      <div className="flex items-center gap-2.5">
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-semibold">
          <Radio className="w-3.5 h-3.5" />
          SIMULATED VERSION
        </span>
        <span className="text-slate-600">
          Deployed on branch <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-mono">{branchName}</code> with in-browser simulated telemetry.
        </span>
      </div>

      <div className="flex items-center gap-2">
        <label htmlFor="sim-scenario-select" className="text-slate-600 font-medium">
          Scenario:
        </label>
        <select
          id="sim-scenario-select"
          value={simState.scenario}
          onChange={(e) => setSimulationScenario(e.target.value as SimulationScenario)}
          className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-800 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-600"
        >
          {(Object.keys(SCENARIO_LABELS) as SimulationScenario[]).map((key) => (
            <option key={key} value={key}>
              {SCENARIO_LABELS[key]}
            </option>
          ))}
        </select>

        {simState.running ? (
          <button
            type="button"
            onClick={pauseSimulation}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-slate-800 text-white font-medium hover:bg-slate-700 transition-colors"
          >
            <Pause className="w-3.5 h-3.5" />
            Pause
          </button>
        ) : (
          <button
            type="button"
            onClick={startSimulation}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-blue-600 text-white font-medium hover:bg-blue-700 transition-colors"
          >
            <Play className="w-3.5 h-3.5" />
            Start
          </button>
        )}

        <button
          type="button"
          onClick={resetSimulation}
          title="Reset simulation"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset
        </button>
      </div>
    </div>
  );
}
