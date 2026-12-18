"""
Reproducible FloodCast audit: regime error, threshold skill, event-level early warning
and leave-deployments-out generalization.

    python -m app.forecasting.audit

Reads the processed 5-minute CSV, the raw CSV (cached to .npz on first use), the current
model and the archived v1 model; writes models/floodcast/audit_report.json.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List

import numpy as np
import pandas as pd

from app.forecasting.dataset_loader import DEFAULT_PROCESSED_DIR, DEFAULT_RAW_DIR, iter_floodnet_chunks
from app.forecasting.event_metrics import (
    EVALUATION_THRESHOLDS_CM,
    REGIMES,
    DecisionTimeline,
    event_warning_metrics,
    find_upward_crossings,
    regime_metrics,
    threshold_forecast_metrics,
)
from app.forecasting.feature_engineering import HORIZONS_MINUTES, REQUIRED_HISTORY_BUCKETS
from app.forecasting.inference import predict_depths
from app.forecasting.model_loader import DEFAULT_MODEL_DIR, load_floodcast_artifacts
from app.forecasting.preprocessing import clean_raw_chunk
from app.forecasting.train_model import (
    PURGE_GAP_MINUTES,
    build_supervised_dataset,
    fit_delta_regressor,
    predict_frame,
    split_deployments_and_time,
)
from app.forecasting.windows import rolling_window_grid

PROCESSED_CSV = DEFAULT_PROCESSED_DIR / "floodnet_5min_resampled.csv"
RAW_CACHE = DEFAULT_PROCESSED_DIR / "floodnet_clean_raw.npz"
V1_DIR = DEFAULT_MODEL_DIR / "previous_v1"
REPORT_PATH = DEFAULT_MODEL_DIR / "audit_report.json"
CV_FOLDS = 5
LOOKOUT_S = 1200
GRADUAL_ONSET_S = 180


def load_raw_observations() -> Dict[str, Any]:
    """Cleaned (deployment, epoch_s, depth_cm) observations from the raw export."""
    if not RAW_CACHE.exists():
        chunks = iter_floodnet_chunks(
            DEFAULT_RAW_DIR / "FloodNet-data-export.csv",
            usecols=["time", "deployment_id", "depth_proc_mm", "error_flag"],
        )
        df = pd.concat([clean_raw_chunk(c) for c in chunks], ignore_index=True)
        df = df.sort_values(["deployment_id", "time"]).drop_duplicates(["deployment_id", "time"], keep="last")
        codes, names = pd.factorize(df["deployment_id"], sort=True)
        np.savez_compressed(
            RAW_CACHE,
            dep_code=codes.astype(np.int16),
            dep_names=np.array(names, dtype=str),
            epoch_s=df["time"].dt.tz_localize(None).to_numpy().astype("datetime64[s]").astype(np.int64),
            depth_cm=df["depth_cm"].to_numpy(np.float32),
        )
    z = np.load(RAW_CACHE)
    code, t, d = z["dep_code"], z["epoch_s"], z["depth_cm"].astype(np.float64)
    return {str(name): (t[code == i], d[code == i]) for i, name in enumerate(z["dep_names"])}


def _epoch_s(series: pd.Series) -> np.ndarray:
    return series.dt.tz_localize(None).to_numpy().astype("datetime64[s]").astype(np.int64)


# ---------------------------------------------------------------------------
# Decision timelines: what each pipeline would have forecast, and when
# ---------------------------------------------------------------------------


def rolling_decisions(t: np.ndarray, d: np.ndarray):
    """Current service: every minute with data, windows anchored at that moment."""
    decision_s, windows, last_obs, max_obs = rolling_window_grid(t, d)
    reported = np.zeros(len(decision_s), dtype=bool)
    reported[-(-t // 60) - (-(-t[0] // 60))] = True
    ok = reported & ~np.isnan(windows).any(axis=1)
    return decision_s[ok], windows[ok], last_obs[ok], max_obs[ok], last_obs[ok]


def aligned_decisions(dep: pd.DataFrame):
    """Waiting for wall-clock 5-minute buckets to complete before forecasting."""
    start = _epoch_s(dep["bucket_utc"])
    slot = (start - start[0]) // 300
    n = int(slot[-1]) + 1
    cols = {}
    for name in ("depth_cm", "last_obs_cm", "max_obs_cm"):
        grid = np.full(n, np.nan)
        grid[slot] = dep[name].to_numpy(float)
        cols[name] = grid
    padded = np.concatenate((np.full(REQUIRED_HISTORY_BUCKETS - 1, np.nan), cols["depth_cm"]))
    windows = np.lib.stride_tricks.sliding_window_view(padded, REQUIRED_HISTORY_BUCKETS)
    ok = ~np.isnan(windows).any(axis=1)
    decision_s = start[0] + (np.arange(n) + 1) * 300
    return decision_s[ok], windows[ok], cols["last_obs_cm"][ok], cols["max_obs_cm"][ok], cols["last_obs_cm"][ok]


def v1_partial_bucket_decisions(t: np.ndarray, d: np.ndarray):
    """The v1 service: wall-clock buckets, newest one partial, re-evaluated on every reading."""
    frame = pd.DataFrame({"b": t // 300, "d": d})
    partial = frame.groupby("b")["d"].expanding().median().to_numpy()
    complete = frame.groupby("b")["d"].median()
    full = complete.reindex(np.arange(complete.index[0], complete.index[-1] + 1))
    slot = (frame["b"] - complete.index[0]).to_numpy()
    values = full.to_numpy()
    windows = np.empty((len(t), REQUIRED_HISTORY_BUCKETS))
    for k in range(1, REQUIRED_HISTORY_BUCKETS):
        src = slot - k
        windows[:, -1 - k] = np.where(src >= 0, values[np.clip(src, 0, None)], np.nan)
    windows[:, -1] = partial
    ok = ~np.isnan(windows).any(axis=1)
    return t[ok], windows[ok], None, None, d[ok]


def _max_forecast(model, metadata, decisions) -> tuple:
    decision_s, windows, last_obs, max_obs, current = decisions
    if len(decision_s) == 0:
        return decision_s, current, np.empty(0)
    preds = predict_depths(model, metadata, windows, last_obs, max_obs)
    worst = preds.max(axis=1)
    bounds = metadata.get("valid_domain_bounds") or {}
    rise = np.abs(windows[:, -1] - windows[:, -2]) / 5.0
    suppressed = (current > bounds.get("max_depth_cm", 250.0)) | (
        rise > bounds.get("max_abs_rise_rate_5m_cm_per_min", 40.0)
    )
    worst[suppressed] = np.nan  # the service withholds out-of-domain forecasts
    return decision_s, current, worst


def _rate_of_rise_max(decisions) -> tuple:
    decision_s, windows, _, _, current = decisions
    rate = (windows[:, -1] - windows[:, -2]) / 5.0
    worst = np.max([np.maximum(0.0, windows[:, -1] + rate * h) for h in HORIZONS_MINUTES], axis=0)
    return decision_s, current, worst


def _gradual(t: np.ndarray, d: np.ndarray, crossing: int) -> bool:
    """True when water was visibly present for at least GRADUAL_ONSET_S before the crossing."""
    j = int(np.searchsorted(t, crossing))
    while j > 0 and d[j - 1] > 1.0 and t[j] - t[j - 1] <= 900:
        j -= 1
    return crossing - t[j] >= GRADUAL_ONSET_S


def event_audit(models, resampled, raw, deployments: List[str], start_s: int) -> Dict[str, Any]:
    forecasts: Dict[str, Dict[str, tuple]] = {
        k: {} for k in ("v2_rolling", "v2_wait_for_bucket", "v1_model_rolling", "v1_as_deployed", "rate_of_rise_rolling")
    }
    for dep_id in deployments:
        t, d = raw[dep_id]
        warm = t >= start_s - 3600
        if warm.sum() < 2:
            continue
        rolling = rolling_decisions(t[warm], d[warm])
        aligned = aligned_decisions(resampled[(resampled.deployment_id == dep_id)].sort_values("bucket_utc"))
        forecasts["v2_rolling"][dep_id] = _max_forecast(*models["v2"], rolling)
        forecasts["v2_wait_for_bucket"][dep_id] = _max_forecast(*models["v2"], aligned)
        forecasts["v1_model_rolling"][dep_id] = _max_forecast(*models["v1"], rolling)
        forecasts["v1_as_deployed"][dep_id] = _max_forecast(*models["v1"], v1_partial_bucket_decisions(t[warm], d[warm]))
        forecasts["rate_of_rise_rolling"][dep_id] = _rate_of_rise_max(rolling)

    report: Dict[str, Any] = {}
    for thr in EVALUATION_THRESHOLDS_CM:
        crossings = {}
        for dep_id in forecasts["v2_rolling"]:
            t, d = raw[dep_id]
            found = find_upward_crossings(t, d, thr)
            crossings[dep_id] = found[found >= start_s]
        per_threshold: Dict[str, Any] = {}
        for label, per_dep in forecasts.items():
            all_lines, gradual_lines = [], []
            for dep_id, (decision_s, current, worst) in per_dep.items():
                keep = decision_s >= start_s
                decision_s, current, worst = decision_s[keep], current[keep], worst[keep]
                valid_s = decision_s[~np.isnan(worst)]
                cross = crossings[dep_id]
                covered = np.array(
                    [np.any((valid_s >= c - LOOKOUT_S) & (valid_s < c)) for c in cross], dtype=bool
                )
                all_lines.append(DecisionTimeline(decision_s, current, worst, cross, covered))
                t, d = raw[dep_id]
                slow = np.array([_gradual(t, d, c) for c in cross], dtype=bool)
                gradual_lines.append(DecisionTimeline(decision_s, current, worst, cross, covered & slow))
            entry = event_warning_metrics(all_lines, thr, lookout_s=LOOKOUT_S)
            gradual = event_warning_metrics(gradual_lines, thr, lookout_s=LOOKOUT_S)
            entry["gradual_onset_only"] = {
                k: gradual[k] for k in ("warned_in_advance", "missed", "detection_rate", "lead_time_minutes")
            }
            entry["gradual_onset_only"]["crossings_scored"] = gradual["warned_in_advance"] + gradual["missed"]
            per_threshold[label] = entry
        report[f"{thr:g}cm"] = per_threshold
    return report


# ---------------------------------------------------------------------------
# Point-forecast audit
# ---------------------------------------------------------------------------


def _wet_decomposition(df: pd.DataFrame, preds: Dict[str, np.ndarray]) -> Dict[str, Any]:
    """Why MAE and RMSE can rank predictors differently on wet rows."""
    out: Dict[str, Any] = {}
    target = df["target_depth_cm"].to_numpy(float)
    current = df["current_depth_cm"].to_numpy(float)
    wet = (current > 0) | (target > 0)
    flat = wet & (np.abs(target - current) < 0.5)
    for name, pred in preds.items():
        err = pred - target
        squared = np.sort(err[wet] ** 2)[::-1]
        out[name] = {
            "median_abs_err_cm": round(float(np.median(np.abs(err[wet]))), 3),
            "flat_rows_mae_cm": round(float(np.abs(err[flat]).mean()), 3),
            "moving_rows_mae_cm": round(float(np.abs(err[wet & ~flat]).mean()), 3),
            "share_of_squared_error_from_worst_1pct": round(
                float(squared[: max(1, len(squared) // 100)].sum() / squared.sum()), 3
            ),
        }
    out["flat_row_share_of_wet_rows"] = round(float(flat.sum() / wet.sum()), 3)
    return out


def point_audit(df: pd.DataFrame, preds: Dict[str, np.ndarray]) -> Dict[str, Any]:
    cur = df["current_depth_cm"].to_numpy(float)
    y = df["target_depth_cm"].to_numpy(float)
    h = df["forecast_horizon_minutes"].to_numpy(float)
    wet = (cur > 0) | (y > 0)

    overall, threshold = {}, {}
    for horizon in HORIZONS_MINUTES:
        m = h == horizon
        overall[f"{horizon}m"] = {
            name: {
                "mae_cm": round(float(np.abs(p[m] - y[m]).mean()), 4),
                "rmse_cm": round(float(np.sqrt(((p[m] - y[m]) ** 2).mean())), 4),
                "wet_mae_cm": round(float(np.abs(p[m & wet] - y[m & wet]).mean()), 4),
                "wet_rmse_cm": round(float(np.sqrt(((p[m & wet] - y[m & wet]) ** 2).mean())), 4),
            }
            for name, p in preds.items()
        }
        threshold[f"{horizon}m"] = {
            f"{thr:g}cm": {name: threshold_forecast_metrics(cur[m], y[m], p[m], thr) for name, p in preds.items()}
            for thr in EVALUATION_THRESHOLDS_CM
        }
    return {
        "overall": overall,
        "by_regime": regime_metrics(cur, y, h, preds, HORIZONS_MINUTES),
        "threshold_skill": threshold,
        "wet_mae_vs_rmse": _wet_decomposition(df, preds),
    }


def cross_validate_deployments(sup: pd.DataFrame) -> Dict[str, Any]:
    """Every deployment is scored by a model that never saw it."""
    wet_counts = sup[sup.target_depth_cm > 0].groupby("deployment_id").size()
    ordered = sorted(sup.deployment_id.unique(), key=lambda d: (-int(wet_counts.get(d, 0)), d))
    preds = np.full(len(sup), np.nan)
    for fold in range(CV_FOLDS):
        held = sup.deployment_id.isin(ordered[fold::CV_FOLDS]).to_numpy()
        model = fit_delta_regressor(sup.loc[~held])
        preds[held] = predict_frame(model, sup.loc[held])

    cur, y = sup.current_depth_cm.to_numpy(float), sup.target_depth_cm.to_numpy(float)
    h = sup.forecast_horizon_minutes.to_numpy(float)
    wet = (cur > 0) | (y > 0)
    frame = pd.DataFrame(
        {
            "dep": sup.deployment_id.to_numpy()[wet],
            "model_abs": np.abs(preds - y)[wet],
            "pers_abs": np.abs(cur - y)[wet],
            "model_sq": ((preds - y) ** 2)[wet],
            "pers_sq": ((cur - y) ** 2)[wet],
        }
    )
    per_dep = frame.groupby("dep").agg(
        rows=("model_abs", "size"), model_mae=("model_abs", "mean"), pers_mae=("pers_abs", "mean"),
        model_mse=("model_sq", "mean"), pers_mse=("pers_sq", "mean"),
    )
    scored = per_dep[per_dep.rows >= 200]
    pooled = regime_metrics(cur, y, h, {"v2": preds, "persistence": cur}, HORIZONS_MINUTES)
    return {
        "folds": CV_FOLDS,
        "deployments": int(sup.deployment_id.nunique()),
        "wet_pooled": {
            "v2_mae_cm": round(float(frame.model_abs.mean()), 4),
            "persistence_mae_cm": round(float(frame.pers_abs.mean()), 4),
            "v2_rmse_cm": round(float(np.sqrt(frame.model_sq.mean())), 4),
            "persistence_rmse_cm": round(float(np.sqrt(frame.pers_sq.mean())), 4),
        },
        "deployments_with_200_plus_wet_rows": int(len(scored)),
        "of_those_v2_beats_persistence_on_rmse": int((scored.model_mse < scored.pers_mse).sum()),
        "of_those_v2_beats_persistence_on_mae": int((scored.model_mae < scored.pers_mae).sum()),
        "by_regime": pooled,
    }


def sampling_audit(raw) -> Dict[str, Any]:
    gaps = np.concatenate([np.diff(t) for t, _ in raw.values() if len(t) > 1])
    wet_gaps = np.concatenate(
        [np.diff(t)[(d[1:] > 0) | (d[:-1] > 0)] for t, d in raw.values() if len(t) > 1]
    )
    out: Dict[str, Any] = {
        "native_interval_s_p25_p50_p75_p90": np.quantile(gaps, [0.25, 0.5, 0.75, 0.9]).tolist(),
        "native_interval_while_wet_s_p25_p50_p75_p90": np.quantile(wet_gaps, [0.25, 0.5, 0.75, 0.9]).tolist(),
        "onset_speed": {},
    }
    for thr in EVALUATION_THRESHOLDS_CM:
        total = slow = 0
        for t, d in raw.values():
            for c in find_upward_crossings(t, d, thr):
                total += 1
                slow += bool(_gradual(t, d, c))
        out["onset_speed"][f"{thr:g}cm"] = {
            "crossings": total,
            "under_3_min_from_first_water": total - slow,
            "share_abrupt": round((total - slow) / total, 3) if total else None,
        }
    return out


def run_audit() -> Dict[str, Any]:
    resampled = pd.read_csv(PROCESSED_CSV)
    resampled["bucket_utc"] = pd.to_datetime(resampled["bucket_utc"], utc=True)
    raw = load_raw_observations()

    models = {}
    for name, model_dir in (("v2", DEFAULT_MODEL_DIR), ("v1", V1_DIR)):
        model, metadata, err = load_floodcast_artifacts(
            model_dir / "floodcast_xgb.json", model_dir / "model_metadata.json"
        )
        if model is None:
            raise SystemExit(f"Cannot load {name} model: {err}")
        models[name] = (model, metadata)

    sup = build_supervised_dataset(resampled)
    splits = split_deployments_and_time(sup)

    report: Dict[str, Any] = {
        "sampling": sampling_audit(raw),
        "regimes": list(REGIMES),
        "point_forecasts": {},
        "events": {},
    }
    for split_name in ("chrono_test", "held_out_test"):
        df = splits[split_name]
        windows = df[["depth_lag_30m", "depth_lag_25m", "depth_lag_20m", "depth_lag_15m",
                      "depth_lag_10m", "depth_lag_5m", "current_depth_cm"]].to_numpy(float)
        # One row per (window, horizon): predict all horizons and pick the row's own
        v1_all = predict_depths(*models["v1"], windows)
        col = (df["forecast_horizon_minutes"].to_numpy(int) // 5) - 1
        preds = {
            "v2": predict_frame(models["v2"][0], df),
            "v1": v1_all[np.arange(len(df)), col],
            "persistence": df["current_depth_cm"].to_numpy(float),
            "rate_of_rise": np.maximum(
                0.0, df["current_depth_cm"] + df["rise_rate_5m"] * df["forecast_horizon_minutes"]
            ).to_numpy(float),
        }
        report["point_forecasts"][split_name] = point_audit(df, preds)

    test_start = int(_epoch_s(splits["chrono_test"]["prediction_timestamp"]).min()) + PURGE_GAP_MINUTES * 60
    report["events"]["chrono_test"] = event_audit(
        models, resampled, raw, sorted(splits["chrono_test"].deployment_id.unique()), test_start
    )
    report["events"]["held_out_test"] = event_audit(
        models, resampled, raw, sorted(splits["held_out_test"].deployment_id.unique()), 0
    )

    held = splits["held_out_test"]
    wet = (held.current_depth_cm > 0) | (held.target_depth_cm > 0)
    held_preds = predict_frame(models["v2"][0], held)
    per_dep = {}
    for dep_id in sorted(held.deployment_id.unique()):
        m = (wet & (held.deployment_id == dep_id)).to_numpy()
        if not m.any():
            continue
        y, cur, p = held.target_depth_cm.to_numpy()[m], held.current_depth_cm.to_numpy()[m], held_preds[m]
        per_dep[dep_id] = {
            "wet_rows": int(m.sum()),
            "v2_mae_cm": round(float(np.abs(p - y).mean()), 3),
            "persistence_mae_cm": round(float(np.abs(cur - y).mean()), 3),
            "v2_rmse_cm": round(float(np.sqrt(((p - y) ** 2).mean())), 3),
            "persistence_rmse_cm": round(float(np.sqrt(((cur - y) ** 2).mean())), 3),
        }
    report["held_out_per_deployment"] = per_dep
    report["leave_deployments_out"] = cross_validate_deployments(sup)
    return report


def main() -> None:
    report = run_audit()
    REPORT_PATH.write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(f"Audit written to {REPORT_PATH}")


if __name__ == "__main__":
    main()
