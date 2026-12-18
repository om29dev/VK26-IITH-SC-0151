"""
The single prediction path shared by training evaluation, offline audit and the live
service, so a model artifact is always interpreted the same way.
"""

from __future__ import annotations

from typing import Any, Mapping, Optional, Sequence

import numpy as np

from app.forecasting.feature_engineering import (
    FEATURE_NAMES_V1,
    HORIZONS_MINUTES,
    build_model_input,
)

TARGET_LEVEL = "level"  # model outputs depth (floodcast-xgb-v1)
TARGET_DELTA = "delta"  # model outputs change from the current window median


def predict_depths(
    model: Any,
    metadata: Mapping[str, Any],
    windows_cm: np.ndarray,
    last_obs_cm: Optional[np.ndarray] = None,
    max_obs_cm: Optional[np.ndarray] = None,
    horizons: Sequence[int] = HORIZONS_MINUTES,
) -> np.ndarray:
    """
    Returns an (n_windows, n_horizons) array of non-negative depth forecasts in cm.

    Delta models are only consulted when there is water somewhere in the lookback; a
    completely dry history forecasts dry, matching how they were trained.
    """
    windows_cm = np.asarray(windows_cm, dtype=np.float64)
    feature_names = list(metadata.get("feature_names") or FEATURE_NAMES_V1)
    n = windows_cm.shape[0]
    current = windows_cm[:, -1]

    if metadata.get("target_mode", TARGET_LEVEL) != TARGET_DELTA:
        x = build_model_input(windows_cm, horizons, feature_names, last_obs_cm, max_obs_cm)
        return np.maximum(0.0, model.predict(x)).reshape(n, len(horizons)).astype(np.float64)

    out = np.repeat(current[:, None], len(horizons), axis=1)
    active = windows_cm.max(axis=1) > 0.0
    if max_obs_cm is not None:
        active |= np.asarray(max_obs_cm, dtype=np.float64) > 0.0
    if active.any():
        x = build_model_input(
            windows_cm[active],
            horizons,
            feature_names,
            None if last_obs_cm is None else np.asarray(last_obs_cm)[active],
            None if max_obs_cm is None else np.asarray(max_obs_cm)[active],
        )
        delta = model.predict(x).reshape(int(active.sum()), len(horizons))
        out[active] = current[active, None] + delta
    return np.maximum(0.0, out)
