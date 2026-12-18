"""
Model loader and offline evaluation metrics for NIRIKSHA FloodCast.
Uses XGBoost native JSON serialization exclusively (never pickle).
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import xgboost as xgb

logger = logging.getLogger("forecasting.model_loader")

BACKEND_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_MODEL_DIR = BACKEND_ROOT / "models" / "floodcast"
DEFAULT_MODEL_PATH = DEFAULT_MODEL_DIR / "floodcast_xgb.json"
DEFAULT_METADATA_PATH = DEFAULT_MODEL_DIR / "model_metadata.json"


def load_floodcast_artifacts(
    model_path: Path = DEFAULT_MODEL_PATH,
    metadata_path: Path = DEFAULT_METADATA_PATH,
) -> Tuple[Optional[xgb.XGBRegressor], Optional[Dict[str, Any]], Optional[str]]:
    """
    Loads the single XGBRegressor model from JSON and its companion metadata JSON.
    Returns (model, metadata, error_message). Never raises on missing/corrupt artifacts
    so backend telemetry ingestion continues gracefully.
    """
    if not model_path.exists():
        msg = f"FloodCast model artifact not found at {model_path}"
        logger.warning(msg)
        return None, None, msg

    try:
        model = xgb.XGBRegressor()
        model.load_model(str(model_path))

        metadata: Dict[str, Any] = {}
        if metadata_path.exists():
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        else:
            logger.warning(f"FloodCast metadata file not found at {metadata_path}")

        logger.info(f"Loaded NIRIKSHA FloodCast model from {model_path}")
        return model, metadata, None
    except Exception as exc:
        msg = f"Failed to load FloodCast JSON model ({model_path}): {exc}"
        logger.error(msg)
        return None, None, msg
