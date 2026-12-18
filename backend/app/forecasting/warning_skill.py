"""
The early-warning summary shown on the dashboard's Analytics Overview card and given to the assistant.

It reads the offline FloodCast audit (models/floodcast/audit_report.json, a replay of the FloodNet
test period), not live telemetry. Regenerate it with `python -m app.forecasting.audit`.
"""
import json
from pathlib import Path
from typing import Any, Dict, Optional

from app.forecasting.model_loader import DEFAULT_MODEL_DIR

AUDIT_REPORT_PATH = DEFAULT_MODEL_DIR / "audit_report.json"

DEFINITIONS = {
    "crossings": "Times the water rose past the threshold. Warned means a warning was active within 20 minutes before it.",
    "detection_rate": "Share of crossings that were warned in advance.",
    "false_warnings": "Warning episodes with no crossing in the 20 minutes after they started.",
    "median_lead_time_minutes": "Typical time between the first warning and the crossing, for warned crossings.",
    "detection_rate_change_points": "Detection rate of this model minus the previous model, in percentage points.",
}


def warning_skill_summary(threshold_cm: int = 10, path: Optional[Path] = None) -> Dict[str, Any]:
    """Raises LookupError when the audit has not been run or has no entry for the threshold."""
    path = path or AUDIT_REPORT_PATH
    if not path.exists():
        raise LookupError("FloodCast audit report not generated. Run `python -m app.forecasting.audit`.")
    try:
        report = json.loads(path.read_text(encoding="utf-8"))
        events = report["events"]["chrono_test"][f"{threshold_cm}cm"]
        current, previous = events["v2_rolling"], events["v1_as_deployed"]
    except (KeyError, ValueError, OSError) as exc:
        raise LookupError(f"No evaluation for {threshold_cm} cm: {exc}") from exc

    lead = current.get("lead_time_minutes") or {}
    prev_rate = previous.get("detection_rate")
    rate = current.get("detection_rate")
    return {
        "source": "Offline replay on FloodNet chronological test period",
        "threshold_cm": threshold_cm,
        "crossings_scored": current["crossings_scored"],
        "crossings_warned": current["warned_in_advance"],
        "detection_rate": rate,
        "warning_episodes": current["warning_episodes"],
        "false_warning_episodes": current["false_warning_episodes"],
        "false_warning_ratio": current["false_warning_ratio"],
        "median_lead_time_minutes": lead.get("median"),
        "previous_model_detection_rate": prev_rate,
        "detection_rate_change_points": (
            round((rate - prev_rate) * 100, 1) if rate is not None and prev_rate is not None else None
        ),
    }
