"""
Training pipeline for NIRIKSHA FloodCast:
Trains a single horizon-conditioned xgboost.XGBRegressor on chunk-processed
NYU FloodNet/FloodSense 5-minute water depth observations.
"""

from __future__ import annotations

import argparse
import datetime
import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd
import xgboost as xgb

from app.forecasting.dataset_loader import (
    DATASET_ATTRIBUTION,
    DATASET_DOI,
    DATASET_LICENSE,
    DEFAULT_PROCESSED_DIR,
    DEFAULT_RAW_DIR,
    ZENODO_RECORD_URL,
)
from app.forecasting.evaluation import evaluate_predictions_by_horizon
from app.forecasting.event_metrics import RAPID_RISE_CM_PER_MIN
from app.forecasting.feature_engineering import (
    FEATURE_NAMES,
    HORIZONS_MINUTES,
    INTRA_WINDOW_FEATURES,
    build_supervised_examples_for_deployment,
)
from app.forecasting.inference import TARGET_DELTA
from app.forecasting.model_loader import DEFAULT_METADATA_PATH, DEFAULT_MODEL_DIR, DEFAULT_MODEL_PATH
from app.forecasting.preprocessing import preprocess_floodnet_csv

logger = logging.getLogger("forecasting.train_model")

MODEL_VERSION = "floodcast-xgb-v2"
PURGE_GAP_MINUTES = 45  # Exceeds max 30m lookback + 15m horizon to prevent split overlap
RAPID_RISE_SAMPLE_WEIGHT = 15.0


def split_deployments_and_time(
    df_supervised: pd.DataFrame,
    held_out_fraction: float = 0.2,
) -> Dict[str, pd.DataFrame]:
    """
    Splits supervised examples into:
    - held_out_test: unseen deployments (~20% of deployments, stratified by flood activity)
    - train / val / chrono_test: chronological split over the remaining deployments with
      purge gaps so overlapping forecast windows never leak across split boundaries.
    """
    if df_supervised.empty:
        raise ValueError("Supervised dataset is empty; cannot split.")

    dep_activity = (
        df_supervised.groupby("deployment_id")["target_depth_cm"]
        .agg(total="count", wet=lambda s: int((s > 0.0).sum()))
        .reset_index()
        .sort_values(["wet", "total", "deployment_id"], ascending=[False, False, True])
    )

    deployments = list(dep_activity["deployment_id"])
    held_out_deps: List[str] = []
    if len(deployments) >= 5:
        step = max(2, int(round(1.0 / held_out_fraction)))
        held_out_deps = [d for idx, d in enumerate(deployments) if idx % step == 1]
    held_out_set = set(held_out_deps)

    held_out_df = df_supervised[df_supervised["deployment_id"].isin(held_out_set)].copy()
    core_df = df_supervised[~df_supervised["deployment_id"].isin(held_out_set)].copy()
    core_df = core_df.sort_values("prediction_timestamp").reset_index(drop=True)

    t_min = core_df["prediction_timestamp"].min()
    t_max = core_df["prediction_timestamp"].max()
    total_span = t_max - t_min
    t_val_boundary = t_min + total_span * 0.70
    t_test_boundary = t_min + total_span * 0.85

    gap = pd.Timedelta(minutes=PURGE_GAP_MINUTES)

    train_df = core_df[core_df["target_timestamp"] < t_val_boundary].copy()
    val_df = core_df[
        (core_df["prediction_timestamp"] >= t_val_boundary + gap)
        & (core_df["target_timestamp"] < t_test_boundary)
    ].copy()
    chrono_test_df = core_df[core_df["prediction_timestamp"] >= t_test_boundary + gap].copy()

    # Fallback to quantile boundaries if deployments are sparse in the latter span
    if len(val_df) < 100 or len(chrono_test_df) < 100:
        q70 = core_df["prediction_timestamp"].quantile(0.70)
        q85 = core_df["prediction_timestamp"].quantile(0.85)
        train_df = core_df[core_df["target_timestamp"] < q70].copy()
        val_df = core_df[
            (core_df["prediction_timestamp"] >= q70 + gap)
            & (core_df["target_timestamp"] < q85)
        ].copy()
        chrono_test_df = core_df[core_df["prediction_timestamp"] >= q85 + gap].copy()

    return {
        "train": train_df,
        "val": val_df,
        "chrono_test": chrono_test_df,
        "held_out_test": held_out_df,
    }


def compute_sample_weights(df_train: pd.DataFrame) -> np.ndarray:
    """
    Upweights non-zero flood events, active depth changes and - most strongly - rapid
    rises, which are rare but are the case an early warning exists for. The weighting
    trades a little falling-water accuracy and more warning episodes for fewer misses.
    """
    is_wet = (df_train["current_depth_cm"] > 0.0) | (df_train["target_depth_cm"] > 0.0)
    delta = df_train["target_depth_cm"] - df_train["current_depth_cm"]
    weights = np.ones(len(df_train), dtype=float)
    weights[is_wet.to_numpy()] = 3.0
    weights[(is_wet & (delta.abs() >= 1.0)).to_numpy()] = 5.0
    rising_fast = delta / df_train["forecast_horizon_minutes"] >= RAPID_RISE_CM_PER_MIN
    weights[rising_fast.to_numpy()] = RAPID_RISE_SAMPLE_WEIGHT
    return weights


# Selected on the validation split only (see README "Model selection").
HYPERPARAMETERS: Dict[str, Any] = {
    "n_estimators": 600,
    "learning_rate": 0.03,
    "max_depth": 5,
    "min_child_weight": 30,
    "subsample": 0.8,
    "colsample_bytree": 0.85,
    "reg_alpha": 0.5,
    "reg_lambda": 2.0,
    "objective": "reg:pseudohubererror",
    "huber_slope": 3.0,
    "random_state": 42,
    "n_jobs": -1,
}


def build_supervised_dataset(resampled_df: pd.DataFrame) -> pd.DataFrame:
    """Supervised rows for every deployment; lookbacks never cross deployments or gaps."""
    parts = [
        build_supervised_examples_for_deployment(grp, horizons=HORIZONS_MINUTES)
        for _, grp in resampled_df.groupby("deployment_id", sort=True)
    ]
    parts = [p for p in parts if not p.empty]
    if not parts:
        raise ValueError("No valid supervised examples could be built from resampled data.")
    return pd.concat(parts, axis=0, ignore_index=True)


def fit_delta_regressor(train_df: pd.DataFrame) -> xgb.XGBRegressor:
    """
    Fits the single horizon-conditioned regressor on depth *change*.

    Only rows with water somewhere in the lookback are used. The filter looks at inputs
    alone (never the target), so it can be applied identically at inference time.
    """
    active = train_df[(train_df["rolling_max_30m"] > 0.0) | (train_df["max_obs_cm"] > 0.0)]
    if active.empty:
        raise ValueError("Training split contains no rows with water in the lookback window.")
    model = xgb.XGBRegressor(**HYPERPARAMETERS)
    model.fit(
        active[FEATURE_NAMES].to_numpy(dtype=np.float32),
        (active["target_depth_cm"] - active["current_depth_cm"]).to_numpy(dtype=np.float32),
        sample_weight=compute_sample_weights(active),
    )
    return model


def predict_frame(model: xgb.XGBRegressor, df: pd.DataFrame) -> np.ndarray:
    """Depth forecasts for supervised rows, with the same dry-lookback gate as inference."""
    preds = df["current_depth_cm"].to_numpy(dtype=np.float64).copy()
    active = ((df["rolling_max_30m"] > 0.0) | (df["max_obs_cm"] > 0.0)).to_numpy()
    if active.any():
        preds[active] += model.predict(df.loc[active, FEATURE_NAMES].to_numpy(dtype=np.float32))
    return np.maximum(0.0, preds)


def train_floodcast_regressor(
    resampled_df: pd.DataFrame,
    model_dir: Path = DEFAULT_MODEL_DIR,
    preprocess_summary: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Trains the single horizon-conditioned XGBRegressor and writes JSON artifacts."""
    model_dir.mkdir(parents=True, exist_ok=True)

    missing = [c for c in INTRA_WINDOW_FEATURES if c not in resampled_df.columns]
    if missing:
        raise ValueError(f"Resampled data lacks {missing}; rerun preprocessing (omit --reuse-processed).")

    splits = split_deployments_and_time(build_supervised_dataset(resampled_df))
    train_df = splits["train"]
    val_df = splits["val"]
    chrono_test_df = splits["chrono_test"]
    held_out_df = splits["held_out_test"]

    if train_df.empty:
        raise ValueError("Insufficient rows after chronological split (train is empty).")

    model = fit_delta_regressor(train_df)

    def score(df: pd.DataFrame) -> Dict[str, Any]:
        return evaluate_predictions_by_horizon(df, predict_frame(model, df)) if not df.empty else {}

    val_metrics = score(val_df)
    chrono_metrics = score(chrono_test_df)
    held_out_metrics = score(held_out_df)

    # Validated input domain bounds derived from training feature distribution
    valid_domain_bounds = {
        "min_depth_cm": 0.0,
        "max_depth_cm": round(float(train_df["current_depth_cm"].max()), 2),
        "p999_depth_cm": round(float(np.quantile(train_df["current_depth_cm"], 0.999)), 2),
        "max_abs_rise_rate_5m_cm_per_min": round(float(np.abs(train_df["rise_rate_5m"]).max()), 3),
    }

    model_path = model_dir / DEFAULT_MODEL_PATH.name
    metadata_path = model_dir / DEFAULT_METADATA_PATH.name
    model.save_model(str(model_path))

    metadata: Dict[str, Any] = {
        "model_name": "NIRIKSHA FloodCast",
        "model_version": MODEL_VERSION,
        "estimator_class": "xgboost.XGBRegressor",
        "single_horizon_conditioned_model": True,
        "serialization_format": "xgboost_json",
        "target_mode": TARGET_DELTA,
        "trained_at_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "dataset": {
            "name": "NYU FloodNet / FloodSense Street-Level Flood Depth",
            "doi": DATASET_DOI,
            "source_url": ZENODO_RECORD_URL,
            "license": DATASET_LICENSE,
            "attribution": DATASET_ATTRIBUTION,
            "preprocessing": preprocess_summary or {},
        },
        "feature_names": FEATURE_NAMES,
        "horizons_minutes": list(HORIZONS_MINUTES),
        "hyperparameters": HYPERPARAMETERS,
        "splits": {
            "purge_gap_minutes": PURGE_GAP_MINUTES,
            "train_rows": int(len(train_df)),
            "val_rows": int(len(val_df)),
            "chrono_test_rows": int(len(chrono_test_df)),
            "held_out_test_rows": int(len(held_out_df)),
            "train_deployments": sorted(train_df["deployment_id"].unique().tolist()),
            "held_out_deployments": sorted(held_out_df["deployment_id"].unique().tolist()),
            "train_period": {
                "start_utc": train_df["prediction_timestamp"].min().isoformat(),
                "end_utc": train_df["prediction_timestamp"].max().isoformat(),
            },
            "val_period": {
                "start_utc": val_df["prediction_timestamp"].min().isoformat(),
                "end_utc": val_df["prediction_timestamp"].max().isoformat(),
            },
            "chrono_test_period": (
                {
                    "start_utc": chrono_test_df["prediction_timestamp"].min().isoformat(),
                    "end_utc": chrono_test_df["prediction_timestamp"].max().isoformat(),
                }
                if not chrono_test_df.empty
                else None
            ),
        },
        "valid_domain_bounds": valid_domain_bounds,
        "validation_metrics": val_metrics,
        "chronological_test_metrics": chrono_metrics,
        "held_out_deployment_metrics": held_out_metrics,
        "known_limitations": [
            "Trained on New York City FloodNet street-sign ultrasonic deployments, not physical NIRIKSHA ESP32 deployments; local field validation is required.",
            "FloodNet contains flood-depth observations only and contains zero electrical leakage or electrocution labels.",
            "Zero-inflated street flood history means dry periods dominate aggregate MAE/RMSE; wet-event subset metrics are reported separately for transparency.",
            "Predictions beyond valid_domain_bounds are flagged as OUT_OF_DOMAIN rather than silently extrapolated.",
        ],
    }

    metadata_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    logger.info(f"Saved FloodCast model -> {model_path} and metadata -> {metadata_path}")
    return metadata


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    parser = argparse.ArgumentParser(description="Train NIRIKSHA FloodCast XGBRegressor.")
    parser.add_argument("--raw-csv", type=Path, default=DEFAULT_RAW_DIR / "FloodNet-data-export.csv")
    parser.add_argument("--processed-dir", type=Path, default=DEFAULT_PROCESSED_DIR)
    parser.add_argument("--model-dir", type=Path, default=DEFAULT_MODEL_DIR)
    parser.add_argument("--reuse-processed", action="store_true", help="Reuse existing 5-min resampled CSV if present.")
    args = parser.parse_args()

    resampled_csv = args.processed_dir / "floodnet_5min_resampled.csv"
    summary_json = args.processed_dir / "preprocess_summary.json"
    preprocess_summary: Optional[Dict[str, Any]] = None

    if args.reuse_processed and resampled_csv.exists():
        logger.info(f"Loading existing resampled dataset from {resampled_csv}...")
        resampled_df = pd.read_csv(resampled_csv)
        resampled_df["bucket_utc"] = pd.to_datetime(resampled_df["bucket_utc"], utc=True)
        if summary_json.exists():
            preprocess_summary = json.loads(summary_json.read_text(encoding="utf-8"))
    else:
        if not args.raw_csv.exists():
            raise SystemExit(
                f"Raw FloodNet CSV not found at {args.raw_csv}. Run `python -m app.forecasting.dataset_loader` first."
            )
        resampled_df, preprocess_summary = preprocess_floodnet_csv(
            raw_csv_path=args.raw_csv,
            processed_dir=args.processed_dir,
        )
        summary_json.write_text(json.dumps(preprocess_summary, indent=2), encoding="utf-8")

    metadata = train_floodcast_regressor(
        resampled_df=resampled_df,
        model_dir=args.model_dir,
        preprocess_summary=preprocess_summary,
    )
    print(json.dumps({
        "model_version": metadata["model_version"],
        "splits": {k: v for k, v in metadata["splits"].items() if not isinstance(v, list)},
        "chronological_test_metrics": metadata["chronological_test_metrics"],
        "held_out_deployment_metrics": metadata["held_out_deployment_metrics"],
    }, indent=2))


if __name__ == "__main__":
    main()
