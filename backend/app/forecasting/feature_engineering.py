"""
Leakage-safe feature engineering shared identically by training and live inference.

Every feature at prediction time t is derived from exactly seven contiguous 5-minute
median buckets [t-30m, t-25m, ..., t-5m, t] of the same deployment/pole. Training and
the live service both call `compute_feature_matrix`, so the two paths cannot drift.

Bucket semantics (matches preprocessing.resample_deployment_5min): the bucket labelled
t holds the median of observations in [t, t+5m). A forecast "h minutes ahead" therefore
targets the median of [t+h, t+h+5m), i.e. measured from the end of the newest bucket
the target window *starts* h-5 minutes later and is centred h-2.5 minutes later.
"""

from __future__ import annotations

from typing import Dict, Iterable, List, Sequence, Tuple

import numpy as np
import pandas as pd

# Feature set used by floodcast-xgb-v1. Kept verbatim so the v1 artifact stays loadable.
FEATURE_NAMES_V1: List[str] = [
    "current_depth_cm",
    "depth_lag_5m",
    "depth_lag_10m",
    "depth_lag_15m",
    "depth_lag_30m",
    "rolling_mean_15m",
    "rolling_mean_30m",
    "rolling_max_15m",
    "rolling_std_15m",
    "rise_rate_5m",
    "rise_rate_15m",
    "rise_acceleration",
    "forecast_horizon_minutes",
]

# Additional features derived from the *same* seven-bucket window: they add no history
# requirement, so warm-up and gap handling are unchanged.
EXTENDED_FEATURES: List[str] = [
    "depth_lag_20m",
    "depth_lag_25m",
    "rolling_min_30m",
    "rolling_max_30m",
    "rise_rate_10m",
    "rise_rate_30m",
    "wet_buckets_30m",
]

# Statistics of the individual observations inside the newest 5-minute window. A rise that
# started two minutes ago barely moves the window median but is visible here.
INTRA_WINDOW_FEATURES: List[str] = ["last_obs_cm", "max_obs_cm"]

ALL_FEATURE_NAMES: List[str] = (
    FEATURE_NAMES_V1[:-1] + EXTENDED_FEATURES + INTRA_WINDOW_FEATURES + ["forecast_horizon_minutes"]
)

# Default feature list for newly trained models.
FEATURE_NAMES: List[str] = ALL_FEATURE_NAMES

REQUIRED_HISTORY_BUCKETS = 7  # t, t-5m, t-10m, t-15m, t-20m, t-25m, t-30m
BUCKET_SECONDS = 300
HORIZONS_MINUTES: Tuple[int, ...] = (5, 10, 15)


def compute_feature_matrix(
    windows_cm: np.ndarray,
    last_obs_cm: np.ndarray | None = None,
    max_obs_cm: np.ndarray | None = None,
) -> Dict[str, np.ndarray]:
    """
    Vectorized horizon-independent features for an (n, 7) array of chronological bucket
    medians [t-30m .. t]. Returns a dict of name -> (n,) float64 arrays for every name in
    ALL_FEATURE_NAMES except `forecast_horizon_minutes`. `last_obs_cm` / `max_obs_cm`
    describe the newest window; when omitted they collapse to its median.
    """
    w = np.asarray(windows_cm, dtype=np.float64)
    if w.ndim != 2 or w.shape[1] != REQUIRED_HISTORY_BUCKETS:
        raise ValueError(f"Expected an (n, {REQUIRED_HISTORY_BUCKETS}) window array, got shape {w.shape}.")

    b_30, b_25, b_20, b_15, b_10, b_5, b_0 = (w[:, i] for i in range(REQUIRED_HISTORY_BUCKETS))
    last_15m = w[:, -3:]

    rise_rate_5m = (b_0 - b_5) / 5.0
    prev_rise_rate_5m = (b_5 - b_10) / 5.0

    return {
        "current_depth_cm": b_0,
        "depth_lag_5m": b_5,
        "depth_lag_10m": b_10,
        "depth_lag_15m": b_15,
        "depth_lag_20m": b_20,
        "depth_lag_25m": b_25,
        "depth_lag_30m": b_30,
        "rolling_mean_15m": last_15m.mean(axis=1),
        "rolling_mean_30m": w.mean(axis=1),
        "rolling_max_15m": last_15m.max(axis=1),
        "rolling_std_15m": last_15m.std(axis=1, ddof=0),
        "rolling_min_30m": w.min(axis=1),
        "rolling_max_30m": w.max(axis=1),
        "rise_rate_5m": rise_rate_5m,
        "rise_rate_10m": (b_0 - b_10) / 10.0,
        "rise_rate_15m": (b_0 - b_15) / 15.0,
        "rise_rate_30m": (b_0 - b_30) / 30.0,
        "rise_acceleration": (rise_rate_5m - prev_rise_rate_5m) / 5.0,
        "wet_buckets_30m": (w > 0.0).sum(axis=1).astype(np.float64),
        "last_obs_cm": b_0 if last_obs_cm is None else np.asarray(last_obs_cm, dtype=np.float64),
        "max_obs_cm": b_0 if max_obs_cm is None else np.asarray(max_obs_cm, dtype=np.float64),
    }


def build_model_input(
    windows_cm: np.ndarray,
    horizons_minutes: Sequence[int],
    feature_names: Sequence[str],
    last_obs_cm: np.ndarray | None = None,
    max_obs_cm: np.ndarray | None = None,
) -> np.ndarray:
    """
    Builds the float32 model matrix for every (window, horizon) pair, window-major:
    row i*len(horizons)+j is window i at horizons_minutes[j].
    """
    unknown = [f for f in feature_names if f not in ALL_FEATURE_NAMES]
    if unknown:
        raise ValueError(f"Model requests unknown FloodCast features: {unknown}")
    for h in horizons_minutes:
        if h not in HORIZONS_MINUTES:
            raise ValueError(f"Unsupported forecast horizon: {h}. Expected one of {HORIZONS_MINUTES}.")

    feats = compute_feature_matrix(windows_cm, last_obs_cm, max_obs_cm)
    n, k = feats["current_depth_cm"].shape[0], len(horizons_minutes)
    cols = []
    for name in feature_names:
        if name == "forecast_horizon_minutes":
            cols.append(np.tile(np.asarray(horizons_minutes, dtype=np.float64), n))
        else:
            cols.append(np.repeat(feats[name], k))
    return np.column_stack(cols).astype(np.float32)


def compute_feature_dict(
    ordered_depths_cm: Sequence[float],
    horizon_minutes: int,
    last_obs_cm: float | None = None,
    max_obs_cm: float | None = None,
) -> Dict[str, float]:
    """
    Full feature dict for one prediction from the trailing seven chronological 5-minute
    buckets [t-30m .. t]. Uses the same code path as training.
    """
    if len(ordered_depths_cm) < REQUIRED_HISTORY_BUCKETS:
        raise ValueError(
            f"Expected at least {REQUIRED_HISTORY_BUCKETS} contiguous 5-minute buckets, got {len(ordered_depths_cm)}."
        )
    if horizon_minutes not in HORIZONS_MINUTES:
        raise ValueError(f"Unsupported forecast horizon: {horizon_minutes}. Expected one of {HORIZONS_MINUTES}.")

    window = np.asarray([float(x) for x in ordered_depths_cm[-REQUIRED_HISTORY_BUCKETS:]], dtype=np.float64)
    feats = compute_feature_matrix(
        window.reshape(1, -1),
        None if last_obs_cm is None else np.array([last_obs_cm]),
        None if max_obs_cm is None else np.array([max_obs_cm]),
    )
    out = {name: float(values[0]) for name, values in feats.items()}
    out["forecast_horizon_minutes"] = float(horizon_minutes)
    return out


def build_supervised_examples_for_deployment(
    df_dep: pd.DataFrame,
    horizons: Iterable[int] = HORIZONS_MINUTES,
) -> pd.DataFrame:
    """
    Constructs leakage-safe supervised rows for a single deployment. Expects columns
    ['deployment_id', 'bucket_utc', 'depth_cm'] on a (possibly gapped) 5-minute UTC grid.
    A row is emitted only when all seven lookback buckets [t-30m..t] and the target
    bucket t+h exist; gaps are never interpolated.
    """
    if df_dep.empty:
        return pd.DataFrame()

    dep = df_dep.sort_values("bucket_utc").drop_duplicates(subset=["bucket_utc"]).reset_index(drop=True)
    dep_id = str(dep["deployment_id"].iloc[0])

    full_idx = pd.date_range(
        start=dep["bucket_utc"].iloc[0],
        end=dep["bucket_utc"].iloc[-1],
        freq="5min",
        tz="UTC",
    )
    series = dep.set_index("bucket_utc")["depth_cm"].reindex(full_idx).astype(np.float64)
    values = series.to_numpy()

    # (n, 7) lookback windows, oldest first; NaN where history is missing
    lag_cols = [series.shift(REQUIRED_HISTORY_BUCKETS - 1 - i).to_numpy() for i in range(REQUIRED_HISTORY_BUCKETS)]
    windows = np.column_stack(lag_cols)
    valid_history = ~np.isnan(windows).any(axis=1)
    if not valid_history.any():
        return pd.DataFrame()

    intra = {}
    for name in INTRA_WINDOW_FEATURES:
        if name in dep.columns:
            column = dep.set_index("bucket_utc")[name].reindex(full_idx).astype(np.float64).to_numpy()
            intra[name] = column[valid_history]
    feats = compute_feature_matrix(np.nan_to_num(windows[valid_history]), **intra)
    base = pd.DataFrame(feats)
    base.insert(0, "prediction_timestamp", full_idx[valid_history])
    base.insert(0, "deployment_id", dep_id)
    valid_pos = np.flatnonzero(valid_history)

    frames: List[pd.DataFrame] = []
    for h in horizons:
        steps = h // 5
        if h % 5 != 0 or steps <= 0:
            raise ValueError(f"Horizon {h} must be a positive multiple of 5 minutes.")
        target_pos = valid_pos + steps
        in_range = target_pos < len(values)
        target = np.full(len(valid_pos), np.nan)
        target[in_range] = values[target_pos[in_range]]
        mask = ~np.isnan(target)
        if not mask.any():
            continue
        sub = base.loc[mask].copy()
        sub["forecast_horizon_minutes"] = float(h)
        sub["target_depth_cm"] = target[mask]
        sub["target_timestamp"] = sub["prediction_timestamp"] + pd.Timedelta(minutes=h)
        frames.append(sub)

    if not frames:
        return pd.DataFrame()
    return pd.concat(frames, axis=0, ignore_index=True)
