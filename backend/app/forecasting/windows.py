"""
Rolling 5-minute windows anchored at the newest observation.

The model was trained on 5-minute medians of roughly one-per-minute observations. Live
ESP32 packets arrive every ~2.3 s, so they are first reduced to 1-minute medians; a
window is then the median of its (up to five) minute values. Anchoring the windows at
the newest reading - instead of at wall-clock :00/:05 boundaries - gives the model a
complete 5-minute window on every update, with the same spacing it saw in training.

`rolling_windows` serves the live service; `rolling_window_grid` is the vectorized form
used by offline replay. Both implement the same definition.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Sequence

import numpy as np

from app.forecasting.feature_engineering import BUCKET_SECONDS, REQUIRED_HISTORY_BUCKETS

MINUTE_SECONDS = 60
MINUTES_PER_WINDOW = BUCKET_SECONDS // MINUTE_SECONDS


@dataclass
class WindowSet:
    """Newest-contiguous-run windows, oldest first."""

    end_times: list[float]
    medians: list[float]
    sample_counts: list[int]
    last_obs_cm: float
    max_obs_cm: float
    has_gap: bool


def rolling_windows(
    times_s: Sequence[float],
    depths_cm: Sequence[float],
    limit: int = REQUIRED_HISTORY_BUCKETS,
) -> Optional[WindowSet]:
    """
    Builds up to `limit` contiguous windows ending at the newest sample. Window k covers
    (T - 300(k+1), T - 300k]. Stops at the first empty window. Inputs must be sorted by time.
    """
    if len(times_s) == 0:
        return None
    t = np.asarray(times_s, dtype=np.float64)
    d = np.asarray(depths_cm, dtype=np.float64)
    newest = t[-1]
    minute_age = np.floor((newest - t) / MINUTE_SECONDS).astype(np.int64)

    end_times: list[float] = []
    medians: list[float] = []
    counts: list[int] = []
    last_obs = max_obs = 0.0
    has_gap = False

    for k in range(limit):
        in_window = (minute_age >= k * MINUTES_PER_WINDOW) & (minute_age < (k + 1) * MINUTES_PER_WINDOW)
        if not in_window.any():
            has_gap = bool((minute_age >= (k + 1) * MINUTES_PER_WINDOW).any())
            break
        ages = minute_age[in_window]
        values = d[in_window]
        # ascending age = newest minute first
        minute_values = [float(np.median(values[ages == a])) for a in np.unique(ages)]
        if k == 0:
            last_obs = minute_values[0]
            max_obs = max(minute_values)
        end_times.append(float(newest - k * BUCKET_SECONDS))
        medians.append(float(np.median(minute_values)))
        counts.append(int(in_window.sum()))

    return WindowSet(end_times[::-1], medians[::-1], counts[::-1], last_obs, max_obs, has_gap)


def _nanmedian_rows(block: np.ndarray) -> np.ndarray:
    """Row-wise median ignoring NaN; NaN for all-NaN rows. Much faster than np.nanmedian."""
    ordered = np.sort(block, axis=1)
    n = np.sum(~np.isnan(block), axis=1)
    rows = np.arange(len(block))
    lo = np.clip((n - 1) // 2, 0, None)
    hi = np.clip(n // 2, 0, block.shape[1] - 1)
    return np.where(n > 0, 0.5 * (ordered[rows, lo] + ordered[rows, hi]), np.nan)


def rolling_window_grid(times_s: np.ndarray, depths_cm: np.ndarray):
    """
    Evaluates `rolling_windows` at every whole minute spanned by one deployment.

    Returns (decision_s, windows (n, 7) oldest first with NaN where empty, last_obs, max_obs).
    last_obs is NaN where the newest window is empty.
    """
    t = np.asarray(times_s, dtype=np.int64)
    d = np.asarray(depths_cm, dtype=np.float64)
    slot = -(-t // MINUTE_SECONDS)  # minute m holds observations in (60(m-1), 60m]
    first, last = int(slot[0]), int(slot[-1])
    n = last - first + 1

    order = np.lexsort((d, slot))
    s_sorted, d_sorted = slot[order], d[order]
    starts = np.flatnonzero(np.concatenate(([True], s_sorted[1:] != s_sorted[:-1])))
    sizes = np.diff(np.append(starts, len(s_sorted)))
    minute = np.full(n, np.nan)
    minute[s_sorted[starts] - first] = 0.5 * (d_sorted[starts + (sizes - 1) // 2] + d_sorted[starts + sizes // 2])

    padded = np.concatenate((np.full(MINUTES_PER_WINDOW - 1, np.nan), minute))
    block = np.lib.stride_tricks.sliding_window_view(padded, MINUTES_PER_WINDOW)  # (n, 5), newest last
    median = _nanmedian_rows(block)
    present = ~np.isnan(block)
    last_idx = MINUTES_PER_WINDOW - 1 - np.argmax(present[:, ::-1], axis=1)
    last_obs = block[np.arange(n), last_idx]
    max_obs = np.where(present.any(axis=1), np.max(np.where(present, block, -np.inf), axis=1), np.nan)

    windows = np.full((n, REQUIRED_HISTORY_BUCKETS), np.nan)
    for k in range(REQUIRED_HISTORY_BUCKETS):
        shift = k * MINUTES_PER_WINDOW
        col = REQUIRED_HISTORY_BUCKETS - 1 - k
        if shift < n:
            windows[shift:, col] = median[: n - shift]

    decision_s = np.arange(first, last + 1, dtype=np.int64) * MINUTE_SECONDS
    return decision_s, windows, last_obs, max_obs
