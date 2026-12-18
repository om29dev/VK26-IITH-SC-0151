"""
Horizon-wise evaluation and baseline comparisons for NIRIKSHA FloodCast.
Baselines are deterministic non-ML heuristics:
1. Persistence: predicted_depth = current_depth_cm
2. Rate-of-rise extrapolation: predicted_depth = max(0, current_depth_cm + rise_rate_5m * horizon)
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Dict, Sequence

import numpy as np
import pandas as pd

from app.forecasting.feature_engineering import HORIZONS_MINUTES
from app.forecasting.model_loader import DEFAULT_METADATA_PATH, DEFAULT_MODEL_PATH, load_floodcast_artifacts


def compute_regression_metrics(y_true: np.ndarray, y_pred: np.ndarray) -> Dict[str, float]:
    err = y_pred - y_true
    mae = float(np.mean(np.abs(err)))
    rmse = float(np.sqrt(np.mean(err ** 2)))
    return {"mae_cm": round(mae, 4), "rmse_cm": round(rmse, 4), "samples": int(len(y_true))}


def evaluate_predictions_by_horizon(
    df_eval: pd.DataFrame,
    xgb_preds: np.ndarray,
    horizons: Sequence[int] = HORIZONS_MINUTES,
) -> Dict[str, Any]:
    """
    Evaluates XGBoost vs Persistence and Rate-of-Rise baselines separately per horizon,
    plus a flood-event subset (where actual or current depth > 0 cm) so zero-inflated
    dry periods do not mask flood escalation behavior.
    """
    results: Dict[str, Any] = {}
    y_all = df_eval["target_depth_cm"].to_numpy(dtype=float)
    persistence_all = df_eval["current_depth_cm"].to_numpy(dtype=float)
    extrap_all = np.maximum(
        0.0,
        df_eval["current_depth_cm"].to_numpy(dtype=float)
        + df_eval["rise_rate_5m"].to_numpy(dtype=float)
        * df_eval["forecast_horizon_minutes"].to_numpy(dtype=float),
    )

    for h in horizons:
        mask = df_eval["forecast_horizon_minutes"].to_numpy(dtype=float) == float(h)
        if not np.any(mask):
            continue
        y_h = y_all[mask]
        xgb_h = xgb_preds[mask]
        pers_h = persistence_all[mask]
        extrap_h = extrap_all[mask]

        horizon_entry: Dict[str, Any] = {
            "xgboost": compute_regression_metrics(y_h, xgb_h),
            "persistence_baseline": compute_regression_metrics(y_h, pers_h),
            "rate_of_rise_baseline": compute_regression_metrics(y_h, extrap_h),
        }

        wet_mask = mask & (
            (df_eval["current_depth_cm"].to_numpy(dtype=float) > 0.0)
            | (df_eval["target_depth_cm"].to_numpy(dtype=float) > 0.0)
        )
        if np.any(wet_mask):
            horizon_entry["wet_events_only"] = {
                "xgboost": compute_regression_metrics(y_all[wet_mask], xgb_preds[wet_mask]),
                "persistence_baseline": compute_regression_metrics(y_all[wet_mask], persistence_all[wet_mask]),
                "rate_of_rise_baseline": compute_regression_metrics(y_all[wet_mask], extrap_all[wet_mask]),
            }

        results[f"{h}m"] = horizon_entry

    return results


def main():
    parser = argparse.ArgumentParser(description="Evaluate FloodCast model against baselines.")
    parser.add_argument("--model-path", type=Path, default=DEFAULT_MODEL_PATH)
    parser.add_argument("--metadata-path", type=Path, default=DEFAULT_METADATA_PATH)
    parser.add_argument(
        "--processed-csv",
        type=Path,
        default=None,
        help="Optional 5-minute resampled CSV to re-score on chronological/held-out splits.",
    )
    args = parser.parse_args()

    model, metadata, err = load_floodcast_artifacts(args.model_path, args.metadata_path)
    if err or model is None:
        raise SystemExit(err or "Model unavailable")

    if args.processed_csv and args.processed_csv.exists():
        from app.forecasting.train_model import build_supervised_dataset, predict_frame, split_deployments_and_time

        df = pd.read_csv(args.processed_csv)
        df["bucket_utc"] = pd.to_datetime(df["bucket_utc"], utc=True)
        splits = split_deployments_and_time(build_supervised_dataset(df))

        live_eval = {}
        for split_name in ("val", "chrono_test", "held_out_test"):
            split_df = splits[split_name]
            if not split_df.empty:
                live_eval[split_name] = evaluate_predictions_by_horizon(split_df, predict_frame(model, split_df))
        print(json.dumps({"model_loaded": True, "live_evaluation": live_eval}, indent=2))
        return

    output = {
        "model_loaded": True,
        "feature_names": (metadata or {}).get("feature_names"),
        "validation_metrics": (metadata or {}).get("validation_metrics"),
        "chronological_test_metrics": (metadata or {}).get("chronological_test_metrics"),
        "held_out_deployment_metrics": (metadata or {}).get("held_out_deployment_metrics"),
        "known_limitations": (metadata or {}).get("known_limitations"),
    }
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
