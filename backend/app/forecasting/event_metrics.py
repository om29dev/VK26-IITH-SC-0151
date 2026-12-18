"""
Flood-event oriented evaluation for NIRIKSHA FloodCast.

Aggregate MAE/RMSE over street-flood telemetry is dominated by dry 0 -> 0 rows, so
this module scores what an early-warning operator actually cares about:

* error by water-level regime (rapid rise / slow rise / stable / falling), using the
  realised change over the forecast horizon;
* per-forecast threshold-crossing skill (hits, misses, false warnings);
* event-level early-warning skill on continuous decision timelines: how many upward
  threshold crossings were warned about in advance, how early, and how many warning
  episodes were never followed by a crossing.

Regime and threshold definitions are module constants so reports remain comparable.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Iterable, List, Mapping, Optional, Sequence

import numpy as np

# Realised rate of change over the horizon, cm/min. 0.5 cm/min = 7.5 cm in 15 minutes.
RAPID_RISE_CM_PER_MIN = 0.5
SLOW_RISE_CM_PER_MIN = 0.05
REGIMES: tuple[str, ...] = ("rapid_rise", "slow_rise", "stable_wet", "falling", "dry")

# No calibrated NIRIKSHA site thresholds exist yet; evaluate a spread of plausible ones.
EVALUATION_THRESHOLDS_CM: tuple[float, ...] = (5.0, 10.0, 20.0, 30.0)


def classify_regimes(current_cm: np.ndarray, target_cm: np.ndarray, horizon_min: np.ndarray) -> np.ndarray:
    """Labels each forecast row by its realised water-level behaviour over the horizon."""
    current_cm = np.asarray(current_cm, dtype=float)
    target_cm = np.asarray(target_cm, dtype=float)
    rate = (target_cm - current_cm) / np.asarray(horizon_min, dtype=float)

    labels = np.full(current_cm.shape, "stable_wet", dtype=object)
    labels[rate <= -SLOW_RISE_CM_PER_MIN] = "falling"
    labels[rate >= SLOW_RISE_CM_PER_MIN] = "slow_rise"
    labels[rate >= RAPID_RISE_CM_PER_MIN] = "rapid_rise"
    labels[(current_cm <= 0.0) & (target_cm <= 0.0)] = "dry"
    return labels


def _error_stats(y_true: np.ndarray, y_pred: np.ndarray) -> Dict[str, float]:
    err = np.asarray(y_pred, dtype=float) - np.asarray(y_true, dtype=float)
    if err.size == 0:
        return {"samples": 0}
    return {
        "samples": int(err.size),
        "mae_cm": round(float(np.mean(np.abs(err))), 4),
        "rmse_cm": round(float(np.sqrt(np.mean(err**2))), 4),
        "bias_cm": round(float(np.mean(err)), 4),
        "median_abs_err_cm": round(float(np.median(np.abs(err))), 4),
    }


def regime_metrics(
    current_cm: np.ndarray,
    target_cm: np.ndarray,
    horizon_min: np.ndarray,
    predictions: Mapping[str, np.ndarray],
    horizons: Sequence[int],
) -> Dict[str, Dict[str, Dict[str, Dict[str, float]]]]:
    """Returns {horizon: {regime: {predictor: stats}}} for every named predictor."""
    regimes = classify_regimes(current_cm, target_cm, horizon_min)
    out: Dict[str, Dict[str, Dict[str, Dict[str, float]]]] = {}
    for h in horizons:
        hmask = np.asarray(horizon_min, dtype=float) == float(h)
        per_regime: Dict[str, Dict[str, Dict[str, float]]] = {}
        for regime in REGIMES:
            mask = hmask & (regimes == regime)
            per_regime[regime] = {
                name: _error_stats(target_cm[mask], np.asarray(pred)[mask]) for name, pred in predictions.items()
            }
        out[f"{h}m"] = per_regime
    return out


def threshold_forecast_metrics(
    current_cm: np.ndarray,
    target_cm: np.ndarray,
    pred_cm: np.ndarray,
    threshold_cm: float,
) -> Dict[str, float]:
    """
    Contingency table for "will depth reach the threshold by the target time?", scored
    only on rows that are still below the threshold now (the only rows where a warning
    is a forecast rather than a restatement of the present).
    """
    below = np.asarray(current_cm, dtype=float) < threshold_cm
    actual = np.asarray(target_cm, dtype=float)[below] >= threshold_cm
    warned = np.asarray(pred_cm, dtype=float)[below] >= threshold_cm

    hits = int(np.sum(warned & actual))
    misses = int(np.sum(~warned & actual))
    false_alarms = int(np.sum(warned & ~actual))
    correct_neg = int(np.sum(~warned & ~actual))
    return {
        "threshold_cm": threshold_cm,
        "hits": hits,
        "misses": misses,
        "false_warnings": false_alarms,
        "correct_negatives": correct_neg,
        "probability_of_detection": _ratio(hits, hits + misses),
        "false_alarm_ratio": _ratio(false_alarms, hits + false_alarms),
        "critical_success_index": _ratio(hits, hits + misses + false_alarms),
    }


def _ratio(num: int, den: int) -> Optional[float]:
    return round(num / den, 4) if den > 0 else None


@dataclass
class DecisionTimeline:
    """
    One contiguous-or-gapped decision timeline for a single deployment.

    decision_s     : decision times (epoch seconds), strictly increasing
    current_cm     : depth estimate available at each decision time (NaN = no forecast)
    max_pred_cm    : maximum forecast across horizons at each decision time (NaN = none)
    crossing_s     : times at which observed depth crossed upward through the threshold,
                     already filtered to "new" crossings (see find_upward_crossings)
    covered        : boolean per crossing - True when the decision timeline had valid
                     forecasts during the lookout window before that crossing
    """

    decision_s: np.ndarray
    current_cm: np.ndarray
    max_pred_cm: np.ndarray
    crossing_s: np.ndarray
    covered: np.ndarray


def find_upward_crossings(
    obs_s: np.ndarray,
    obs_cm: np.ndarray,
    threshold_cm: float,
    rearm_below_s: float = 1800.0,
    max_obs_gap_s: float = 900.0,
) -> np.ndarray:
    """
    Upward threshold crossings in a raw observation stream. A crossing is the first of
    two consecutive observations >= threshold (debounces single-sample spikes), counted
    only when the stream had been continuously below threshold for `rearm_below_s` with
    no observation gap longer than `max_obs_gap_s` (so recoveries from data dropouts are
    not counted as new floods).
    """
    obs_s = np.asarray(obs_s, dtype=np.int64)
    obs_cm = np.asarray(obs_cm, dtype=float)
    if obs_s.size < 2:
        return np.empty(0, dtype=np.int64)

    above = obs_cm >= threshold_cm
    confirmed = above[:-1] & above[1:]
    crossings: List[int] = []
    below_since: Optional[int] = None
    prev_t: Optional[int] = None
    in_event = False

    for i in range(obs_s.size - 1):
        t = int(obs_s[i])
        if prev_t is not None and t - prev_t > max_obs_gap_s:
            below_since = None  # unknown state across a dropout
            in_event = False
        prev_t = t
        if confirmed[i]:
            if not in_event and below_since is not None and t - below_since >= rearm_below_s:
                crossings.append(t)
            in_event = True
            below_since = None
        elif not above[i]:
            if in_event or below_since is None:
                below_since = t
            in_event = False
    return np.asarray(crossings, dtype=np.int64)


def event_warning_metrics(
    timelines: Iterable[DecisionTimeline],
    threshold_cm: float,
    lookout_s: float = 1200.0,
    false_warning_grace_s: float = 1200.0,
) -> Dict[str, object]:
    """
    Event-level early-warning skill.

    A warning is active at a decision time when the depth is still below the threshold
    but the forecast reaches it. Consecutive active decisions form a warning episode.

    * A crossing is *warned* if an episode started within `lookout_s` before it; lead
      time is the crossing time minus the earliest such episode start.
    * A crossing is *missed* if no warning was active before it inside the lookout.
    * An episode is a *false warning* if no crossing follows its start within
      `false_warning_grace_s`.
    Only crossings whose lookout window had forecasts (`covered`) are scored.
    """
    leads: List[float] = []
    warned = missed = uncovered = 0
    episodes = false_eps = 0

    for tl in timelines:
        valid = ~np.isnan(tl.max_pred_cm) & ~np.isnan(tl.current_cm)
        active = valid & (tl.current_cm < threshold_cm) & (tl.max_pred_cm >= threshold_cm)
        starts = tl.decision_s[np.flatnonzero(active & ~np.concatenate(([False], active[:-1])))]

        for cross_t, is_covered in zip(tl.crossing_s, tl.covered, strict=True):
            if not is_covered:
                uncovered += 1
                continue
            in_window = starts[(starts >= cross_t - lookout_s) & (starts < cross_t)]
            # An episode may have begun before the lookout and still be running.
            running = active[(tl.decision_s >= cross_t - lookout_s) & (tl.decision_s < cross_t)]
            if in_window.size:
                warned += 1
                leads.append(float(cross_t - in_window.min()))
            elif running.any():
                warned += 1
                leads.append(float(lookout_s))
            else:
                missed += 1

        for s in starts:
            episodes += 1
            follow = tl.crossing_s[(tl.crossing_s >= s) & (tl.crossing_s <= s + false_warning_grace_s)]
            if follow.size == 0:
                false_eps += 1

    lead_arr = np.asarray(leads, dtype=float) / 60.0
    scored = warned + missed
    return {
        "threshold_cm": threshold_cm,
        "crossings_scored": scored,
        "crossings_without_forecast_coverage": uncovered,
        "warned_in_advance": warned,
        "missed": missed,
        "detection_rate": _ratio(warned, scored),
        "warning_episodes": episodes,
        "false_warning_episodes": false_eps,
        "false_warning_ratio": _ratio(false_eps, episodes),
        "lead_time_minutes": (
            {
                "median": round(float(np.median(lead_arr)), 2),
                "p25": round(float(np.quantile(lead_arr, 0.25)), 2),
                "p75": round(float(np.quantile(lead_arr, 0.75)), 2),
                "mean": round(float(np.mean(lead_arr)), 2),
            }
            if lead_arr.size
            else None
        ),
    }
