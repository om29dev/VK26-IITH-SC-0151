"""
Real-time NIRIKSHA FloodCast inference service.
Keeps the recent high-frequency ESP32 readings (~2.3-2.7s) per pole, summarises them
into rolling 5-minute median windows anchored at the newest reading, enforces warm-up,
staleness and domain bounds, and evaluates per-pole flood-escalation thresholds.
"""

from __future__ import annotations

import asyncio
import datetime
import json
import logging
import math
import time
from bisect import insort
from collections import deque
from pathlib import Path
from typing import Any, Callable, Deque, Dict, Iterable, List, Optional, Tuple

import numpy as np

from app.forecasting.feature_engineering import (
    BUCKET_SECONDS,
    FEATURE_NAMES,
    HORIZONS_MINUTES,
    REQUIRED_HISTORY_BUCKETS,
)
from app.forecasting.inference import predict_depths
from app.forecasting.model_loader import (
    DEFAULT_METADATA_PATH,
    DEFAULT_MODEL_DIR,
    DEFAULT_MODEL_PATH,
    load_floodcast_artifacts,
)
from app.forecasting.schemas import (
    ForecastHorizonsResponse,
    ForecastHistoryEntry,
    ForecastStatus,
    ForecastSystemStatusResponse,
    PoleForecastResponse,
    WebSocketFloodForecastPayload,
)
from app.forecasting.windows import WindowSet, rolling_windows

logger = logging.getLogger("forecasting.predictor")

DEFAULT_SITE_THRESHOLDS_PATH = DEFAULT_MODEL_DIR / "site_thresholds.json"
CHART_WINDOWS = 12
SAMPLE_RETENTION_SECONDS = (CHART_WINDOWS + 1) * BUCKET_SECONDS
# Poles report every ~2.3-2.7s; a minute of silence means the forecast no longer describes now.
STALE_AFTER_SECONDS = 60.0
MAX_FORECAST_HISTORY_PER_POLE = 120


class FloodCastService:
    """Thread/async-safe in-memory FloodCast orchestrator initialized once at startup."""

    def __init__(
        self,
        model_path: Path = DEFAULT_MODEL_PATH,
        metadata_path: Path = DEFAULT_METADATA_PATH,
        thresholds_path: Path = DEFAULT_SITE_THRESHOLDS_PATH,
        clock: Callable[[], float] = time.time,
    ):
        self._clock = clock
        self.model_path = model_path
        self.metadata_path = metadata_path
        self.thresholds_path = thresholds_path
        self.model = None
        self.metadata: Dict[str, Any] = {}
        self.load_error: Optional[str] = None

        # Recent (timestamp, depth_cm) readings per pole, sorted by time
        self._samples: Dict[int, Deque[Tuple[float, float]]] = {}
        self._latest_sensor_connected: Dict[int, bool] = {}
        self._latest_depth_cm: Dict[int, Optional[float]] = {}
        self._latest_rise_rate: Dict[int, Optional[float]] = {}
        self._latest_forecast: Dict[int, PoleForecastResponse] = {}
        self._forecast_history: Dict[int, Deque[ForecastHistoryEntry]] = {}

        # Per-pole configurable site warning thresholds (None = requires local calibration)
        self._site_thresholds_cm: Dict[int, Optional[float]] = self._load_site_thresholds()
        # Applies to every node without a limit of its own
        self._default_threshold_cm: Optional[float] = self._load_default_threshold()

    def reset_history(self):
        """Drops rolling windows and cached forecasts; model and site thresholds stay."""
        self._samples.clear()
        self._latest_sensor_connected.clear()
        self._latest_depth_cm.clear()
        self._latest_rise_rate.clear()
        self._latest_forecast.clear()
        self._forecast_history.clear()

    def load_model(self) -> bool:
        model, metadata, err = load_floodcast_artifacts(self.model_path, self.metadata_path)
        self.model = model
        self.metadata = metadata or {}
        self.load_error = err
        return model is not None

    def _load_site_thresholds(self) -> Dict[int, Optional[float]]:
        defaults: Dict[int, Optional[float]] = {1: None, 2: None, 3: None}
        if not self.thresholds_path.exists():
            return defaults
        try:
            raw = json.loads(self.thresholds_path.read_text(encoding="utf-8"))
            for k, v in raw.get("pole_thresholds_cm", {}).items():
                pid = int(k)
                defaults[pid] = float(v) if v is not None else None
        except Exception as exc:
            logger.warning(f"Failed to read site thresholds config: {exc}")
        return defaults

    def _load_default_threshold(self) -> Optional[float]:
        try:
            value = json.loads(self.thresholds_path.read_text(encoding="utf-8")).get("default_threshold_cm")
            return float(value) if value is not None else None
        except FileNotFoundError:
            return None
        except Exception as exc:
            logger.warning(f"Failed to read the limit for all nodes: {exc}")
            return None

    def get_default_threshold(self) -> Optional[float]:
        return self._default_threshold_cm

    def limit_for(self, pole_id: int) -> Optional[float]:
        """The node's own warning depth, else the one set for all nodes."""
        own = self._site_thresholds_cm.get(pole_id)
        return own if own is not None else self._default_threshold_cm

    def get_site_thresholds(self) -> Dict[int, Optional[float]]:
        return dict(self._site_thresholds_cm)

    def set_site_threshold(self, pole_id: Optional[int], threshold_cm: Optional[float]) -> Dict[int, Optional[float]]:
        if threshold_cm is not None and (math.isnan(threshold_cm) or math.isinf(threshold_cm) or threshold_cm <= 0):
            raise ValueError("Site warning threshold must be a positive number in centimetres, or null.")
        value = round(float(threshold_cm), 2) if threshold_cm is not None else None
        if pole_id is None:
            self._default_threshold_cm = value
        else:
            self._site_thresholds_cm[int(pole_id)] = value
        try:
            self.thresholds_path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "requires_local_calibration": True,
                "note": (
                    "Site-specific flood escalation thresholds around electrical infrastructure must be calibrated "
                    "to local pole foundation, conduit junction box, and curb geometry."
                ),
                "default_threshold_cm": self._default_threshold_cm,
                "pole_thresholds_cm": {str(k): v for k, v in sorted(self._site_thresholds_cm.items())},
            }
            self.thresholds_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
            try:
                loop = asyncio.get_running_loop()
                from app.db.settings_repo import set_setting
                loop.create_task(set_setting("flood_thresholds", payload))
            except RuntimeError:
                pass
        except Exception as exc:
            logger.warning(f"Could not persist site thresholds config: {exc}")

        # Re-evaluate threshold flags on cached forecast if available
        for cached in list(self._latest_forecast.values()):
            self._apply_site_threshold(cached)
        return self.get_site_thresholds()

    async def restore_thresholds_from_db(self) -> None:
        """Loads saved flood thresholds from PostgreSQL so all instances share the same limits."""
        from app.db.settings_repo import get_setting
        saved = await get_setting("flood_thresholds")
        if not saved:
            return
        if "default_threshold_cm" in saved:
            val = saved.get("default_threshold_cm")
            self._default_threshold_cm = float(val) if val is not None else None
        raw_poles = saved.get("pole_thresholds_cm")
        if isinstance(raw_poles, dict):
            for k, v in raw_poles.items():
                try:
                    self._site_thresholds_cm[int(k)] = float(v) if v is not None else None
                except (TypeError, ValueError):
                    continue
        for cached in list(self._latest_forecast.values()):
            self._apply_site_threshold(cached)

    def _domain_bounds(self) -> Dict[str, float]:
        bounds = self.metadata.get("valid_domain_bounds") or {}
        return {
            "min_depth_cm": float(bounds.get("min_depth_cm", 0.0)),
            "max_depth_cm": float(bounds.get("max_depth_cm", 250.0)),
            "max_abs_rise_rate_5m_cm_per_min": float(bounds.get("max_abs_rise_rate_5m_cm_per_min", 40.0)),
        }

    def _apply_site_threshold(self, resp: PoleForecastResponse) -> None:
        thresh = self.limit_for(resp.pole_id)
        resp.site_warning_threshold_cm = thresh
        resp.threshold_breach_horizon_minutes = None
        resp.escalation_warning = False
        if thresh is None:
            return
        if resp.current_depth_cm is not None and resp.current_depth_cm >= thresh:
            resp.escalation_warning = True
            resp.threshold_breach_horizon_minutes = 0
            return
        if resp.forecast_status != "MODEL_READY":
            return
        horizon_pairs = (
            (5, resp.forecast.five_minutes),
            (10, resp.forecast.ten_minutes),
            (15, resp.forecast.fifteen_minutes),
        )
        for mins, val in horizon_pairs:
            if val is not None and val >= thresh:
                resp.escalation_warning = True
                resp.threshold_breach_horizon_minutes = mins
                break

    def _record_observation(self, pole_id: int, timestamp: float, depth_cm: float) -> None:
        samples = self._samples.setdefault(pole_id, deque())
        item = (float(timestamp), float(depth_cm))
        if samples and item[0] < samples[-1][0]:
            ordered = list(samples)
            insort(ordered, item)
            samples = self._samples[pole_id] = deque(ordered)
        else:
            samples.append(item)
        horizon = samples[-1][0] - SAMPLE_RETENTION_SECONDS
        while samples and samples[0][0] <= horizon:
            samples.popleft()

    def _windows(self, pole_id: int, limit: int = REQUIRED_HISTORY_BUCKETS) -> Optional[WindowSet]:
        samples = self._samples.get(pole_id)
        if not samples:
            return None
        return rolling_windows([t for t, _ in samples], [d for _, d in samples], limit=limit)

    def _window_count(self, pole_id: int) -> int:
        windows = self._windows(pole_id)
        return len(windows.medians) if windows else 0

    @staticmethod
    def _is_water_sensor_connected(packet: Dict[str, Any]) -> Tuple[bool, Optional[float]]:
        sensors = packet.get("sensors")
        if isinstance(sensors, dict) and isinstance(sensors.get("water_depth"), dict):
            wd_entry = sensors["water_depth"]
            if wd_entry.get("status") != "CONNECTED":
                return False, None
            val = wd_entry.get("val", packet.get("water_depth"))
        else:
            val = packet.get("water_depth")

        if val is None:
            return False, None
        try:
            fval = float(val)
        except (TypeError, ValueError):
            return False, None
        if math.isnan(fval) or math.isinf(fval):
            return False, None
        return True, fval

    def hydrate_from_recent_telemetry(self, rows: List[Dict[str, Any]]) -> int:
        """Rebuilds in-memory 5-minute median buckets once on startup from recent DB rows."""
        hydrated = 0
        for row in rows:
            try:
                pole_id = int(row.get("pole_id", 1))
                ts = float(row.get("timestamp", 0.0))
                if ts <= 0:
                    continue
                connected, depth_cm = self._is_water_sensor_connected(row)
                if not connected or depth_cm is None or depth_cm < 0:
                    continue
                self._latest_sensor_connected[pole_id] = True
                self._latest_depth_cm[pole_id] = round(depth_cm, 2)
                self._record_observation(pole_id, ts, depth_cm)
                hydrated += 1
            except Exception:
                continue
        for pole_id in list(self._samples.keys()):
            self.evaluate_pole(pole_id, persist_history=False)
        logger.info(f"FloodCast hydrated {hydrated} historical observations across {len(self._samples)} poles.")
        return hydrated

    def process_packet(self, packet: Dict[str, Any]) -> Tuple[PoleForecastResponse, WebSocketFloodForecastPayload]:
        """
        Ingests a normalized telemetry packet, updates the rolling 5-minute windows,
        and generates horizon-conditioned predictions when ready. Never raises.
        """
        pole_id = int(packet.get("pole_id", 1))
        timestamp = float(packet.get("timestamp") or datetime.datetime.now(datetime.timezone.utc).timestamp())
        connected, depth_cm = self._is_water_sensor_connected(packet)
        self._latest_sensor_connected[pole_id] = connected
        self._latest_depth_cm[pole_id] = round(depth_cm, 2) if depth_cm is not None else None
        raw_rate = packet.get("rise_rate")
        if isinstance(raw_rate, (int, float)) and not (math.isnan(raw_rate) or math.isinf(raw_rate)):
            self._latest_rise_rate[pole_id] = float(raw_rate)

        if connected and depth_cm is not None:
            if depth_cm >= 0.0:
                self._record_observation(pole_id, timestamp, depth_cm)
            else:
                # Negative distance/depth reading is physically invalid / out-of-domain
                resp = self._build_status_response(
                    pole_id=pole_id,
                    status="OUT_OF_DOMAIN",
                    current_depth_cm=round(depth_cm, 2),
                    observed_buckets=self._window_count(pole_id),
                    detail="Negative water_depth reading (< 0.0 cm) is physically invalid.",
                    out_of_domain_reasons=[f"water_depth={depth_cm:.2f}cm < 0.0cm"],
                    data_quality="INVALID_READING",
                )
                self._latest_forecast[pole_id] = resp
                return resp, self.to_ws_payload(resp)

        resp = self.evaluate_pole(pole_id, persist_history=True)
        return resp, self.to_ws_payload(resp)

    def _trend_horizons(self, pole_id: int, current_depth: float) -> Tuple[ForecastHorizonsResponse, float]:
        """Short-term linear projection so upcoming 5/10/15-min values are shown during warmup."""
        rate = self._latest_rise_rate.get(pole_id)
        if rate is None:
            samples = self._samples.get(pole_id)
            if samples and len(samples) >= 2:
                dt_min = (samples[-1][0] - samples[0][0]) / 60.0
                rate = (samples[-1][1] - samples[0][1]) / dt_min if dt_min >= 0.05 else 0.0
            else:
                rate = 0.0
        rate = max(-40.0, min(40.0, float(rate)))

        def proj(m: int) -> float:
            return round(max(0.0, min(400.0, current_depth + rate * m)), 2)

        return ForecastHorizonsResponse(
            **{"5_minutes": proj(5), "10_minutes": proj(10), "15_minutes": proj(15)}
        ), round(rate, 3)

    def _build_status_response(
        self,
        pole_id: int,
        status: ForecastStatus,
        current_depth_cm: Optional[float],
        observed_buckets: int,
        detail: str,
        out_of_domain_reasons: Optional[List[str]] = None,
        data_quality: str = "LIMITED",
        forecast: Optional[ForecastHorizonsResponse] = None,
        rise_rate: Optional[float] = None,
    ) -> PoleForecastResponse:
        resp = PoleForecastResponse(
            pole_id=pole_id,
            model_version=str(self.metadata.get("model_version", "floodcast-xgb-v2")),
            generated_at=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            current_depth_cm=current_depth_cm,
            forecast=forecast or ForecastHorizonsResponse(),
            rise_rate_cm_per_minute=rise_rate,
            forecast_status=status,
            status_detail=detail,
            data_quality=data_quality,
            observed_buckets=observed_buckets,
            required_buckets=REQUIRED_HISTORY_BUCKETS,
            out_of_domain_reasons=out_of_domain_reasons or [],
        )
        self._apply_site_threshold(resp)
        return resp

    def evaluate_pole(self, pole_id: int, persist_history: bool = False) -> PoleForecastResponse:
        connected = self._latest_sensor_connected.get(pole_id, False)
        current_depth = self._latest_depth_cm.get(pole_id)

        if not connected or current_depth is None:
            resp = self._build_status_response(
                pole_id=pole_id,
                status="SENSOR_UNAVAILABLE",
                current_depth_cm=None,
                observed_buckets=0,
                detail="Water-depth sensor is NOT_CONNECTED or not fitted on this pole.",
                data_quality="SENSOR_NOT_CONNECTED",
            )
            self._latest_forecast[pole_id] = resp
            return resp

        windows = self._windows(pole_id)
        observed = len(windows.medians) if windows else 0

        if self.model is None:
            trend_fc, trend_rate = self._trend_horizons(pole_id, current_depth)
            resp = self._build_status_response(
                pole_id=pole_id,
                status="MODEL_UNAVAILABLE",
                current_depth_cm=current_depth,
                observed_buckets=observed,
                detail=self.load_error or "FloodCast XGBoost model is not loaded.",
                data_quality="OK" if observed >= REQUIRED_HISTORY_BUCKETS else "WARMING_UP",
                forecast=trend_fc,
                rise_rate=trend_rate,
            )
            self._latest_forecast[pole_id] = resp
            return resp

        if windows is None:
            trend_fc, trend_rate = self._trend_horizons(pole_id, current_depth)
            resp = self._build_status_response(
                pole_id=pole_id,
                status="INSUFFICIENT_HISTORY",
                current_depth_cm=current_depth,
                observed_buckets=0,
                detail="Using live rise-rate projection while collecting initial 5-minute buckets.",
                data_quality="INSUFFICIENT_HISTORY",
                forecast=trend_fc,
                rise_rate=trend_rate,
            )
            self._latest_forecast[pole_id] = resp
            return resp

        if observed < REQUIRED_HISTORY_BUCKETS:
            status: ForecastStatus = "INSUFFICIENT_HISTORY" if windows.has_gap else "WARMING_UP"
            detail = (
                f"History gap broke the 30-minute contiguous window ({observed}/{REQUIRED_HISTORY_BUCKETS} 5-min buckets)."
                if windows.has_gap
                else f"Live trend active while collecting 5-minute observations ({observed}/{REQUIRED_HISTORY_BUCKETS} buckets ready)."
            )
            trend_fc, trend_rate = self._trend_horizons(pole_id, current_depth)
            resp = self._build_status_response(
                pole_id=pole_id,
                status=status,
                current_depth_cm=current_depth,
                observed_buckets=observed,
                detail=detail,
                data_quality="GAP_DETECTED" if windows.has_gap else "WARMING_UP",
                forecast=trend_fc,
                rise_rate=trend_rate,
            )
            self._latest_forecast[pole_id] = resp
            return resp

        rise_rate = (windows.medians[-1] - windows.medians[-2]) / (BUCKET_SECONDS / 60.0)
        bounds = self._domain_bounds()
        ood_reasons: List[str] = []
        if current_depth < bounds["min_depth_cm"] or current_depth > bounds["max_depth_cm"]:
            ood_reasons.append(
                f"current_depth_cm={current_depth:.2f} outside trained range [{bounds['min_depth_cm']:.1f}, {bounds['max_depth_cm']:.1f}]"
            )
        if abs(rise_rate) > bounds["max_abs_rise_rate_5m_cm_per_min"]:
            ood_reasons.append(
                f"|rise_rate_5m|={abs(rise_rate):.2f} exceeds {bounds['max_abs_rise_rate_5m_cm_per_min']:.2f} cm/min"
            )

        if ood_reasons:
            resp = self._build_status_response(
                pole_id=pole_id,
                status="OUT_OF_DOMAIN",
                current_depth_cm=current_depth,
                observed_buckets=observed,
                detail="Telemetry input falls outside the validated FloodNet training domain.",
                out_of_domain_reasons=ood_reasons,
                data_quality="OUT_OF_DOMAIN",
            )
            self._latest_forecast[pole_id] = resp
            return resp

        preds = predict_depths(
            self.model,
            self.metadata,
            np.array([windows.medians]),
            np.array([windows.last_obs_cm]),
            np.array([windows.max_obs_cm]),
        )[0]
        pred_map = {h: round(float(preds[idx]), 2) for idx, h in enumerate(HORIZONS_MINUTES)}

        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        resp = PoleForecastResponse(
            pole_id=pole_id,
            model_version=str(self.metadata.get("model_version", "floodcast-xgb-v2")),
            generated_at=now_iso,
            current_depth_cm=round(float(current_depth), 2),
            forecast=ForecastHorizonsResponse(
                **{"5_minutes": pred_map[5], "10_minutes": pred_map[10], "15_minutes": pred_map[15]}
            ),
            rise_rate_cm_per_minute=round(float(rise_rate), 3),
            forecast_status="MODEL_READY",
            status_detail="Predictions generated from 7 contiguous rolling 5-minute median windows.",
            data_quality="GOOD",
            observed_buckets=observed,
            required_buckets=REQUIRED_HISTORY_BUCKETS,
            out_of_domain_reasons=[],
        )
        self._apply_site_threshold(resp)
        self._latest_forecast[pole_id] = resp

        if persist_history:
            hist = self._forecast_history.setdefault(pole_id, deque(maxlen=MAX_FORECAST_HISTORY_PER_POLE))
            minute_epoch = float(int(windows.end_times[-1]) // 60 * 60)
            entry = ForecastHistoryEntry(
                pole_id=pole_id,
                generated_at=now_iso,
                bucket_timestamp=minute_epoch,
                current_depth_cm=round(float(current_depth), 2),
                pred_5m_cm=pred_map[5],
                pred_10m_cm=pred_map[10],
                pred_15m_cm=pred_map[15],
                rise_rate_cm_per_minute=resp.rise_rate_cm_per_minute,
                forecast_status="MODEL_READY",
            )
            if not hist or hist[-1].bucket_timestamp != minute_epoch:
                hist.append(entry)
            else:
                hist[-1] = entry

        return resp

    @staticmethod
    def to_ws_payload(resp: PoleForecastResponse) -> WebSocketFloodForecastPayload:
        return WebSocketFloodForecastPayload(
            status=resp.forecast_status,
            model_version=resp.model_version,
            generated_at=resp.generated_at,
            current_depth_cm=resp.current_depth_cm,
            rise_rate_cm_per_minute=resp.rise_rate_cm_per_minute,
            observed_buckets=resp.observed_buckets,
            required_buckets=resp.required_buckets,
            status_detail=resp.status_detail,
            out_of_domain_reasons=resp.out_of_domain_reasons,
            horizons={
                "5": resp.forecast.five_minutes,
                "10": resp.forecast.ten_minutes,
                "15": resp.forecast.fifteen_minutes,
            },
        )

    def get_pole_forecast(self, pole_id: int) -> PoleForecastResponse:
        samples = self._samples.get(pole_id)
        if samples and self._latest_sensor_connected.get(pole_id):
            age = self._clock() - samples[-1][0]
            if age > STALE_AFTER_SECONDS:
                return self._build_status_response(
                    pole_id=pole_id,
                    status="INSUFFICIENT_HISTORY",
                    current_depth_cm=None,
                    observed_buckets=0,
                    detail=f"Telemetry is stale: no water-depth reading for {int(age)} s.",
                    data_quality="STALE",
                )
        if pole_id in self._latest_forecast:
            cached = self._latest_forecast[pole_id]
            self._apply_site_threshold(cached)
            return cached
        return self.evaluate_pole(pole_id, persist_history=False)

    def get_pole_forecast_history(self, pole_id: int, limit: int = 50) -> Dict[str, Any]:
        hist = list(self._forecast_history.get(pole_id, []))[-limit:]
        windows = self._windows(pole_id, limit=CHART_WINDOWS)
        observed_series = (
            [
                {
                    "bucket_timestamp": end,
                    "bucket_iso": datetime.datetime.fromtimestamp(end, tz=datetime.timezone.utc).isoformat(),
                    "depth_cm": round(median, 2),
                    "sample_count": count,
                }
                for end, median, count in zip(windows.end_times, windows.medians, windows.sample_counts, strict=True)
            ]
            if windows
            else []
        )
        return {
            "pole_id": pole_id,
            "observed_5min_buckets": observed_series,
            "forecasts": [item.model_dump() for item in hist],
        }

    def get_system_status(self, pole_ids: Iterable[int] = ()) -> ForecastSystemStatusResponse:
        """Model details and the forecast state of every node in the layout or with a forecast."""
        dataset_meta = self.metadata.get("dataset") or {}
        pole_statuses: Dict[int, ForecastStatus] = {}
        for pid in sorted(set(pole_ids) | set(self._latest_forecast.keys())):
            pole_statuses[pid] = self.get_pole_forecast(pid).forecast_status

        return ForecastSystemStatusResponse(
            model_loaded=self.model is not None,
            model_version=str(self.metadata.get("model_version", "floodcast-xgb-v2")),
            model_path=str(self.model_path),
            feature_names=list(self.metadata.get("feature_names") or FEATURE_NAMES),
            horizons_minutes=list(self.metadata.get("horizons_minutes") or [5, 10, 15]),
            training_dataset_doi=dataset_meta.get("doi"),
            training_dataset_license=dataset_meta.get("license"),
            trained_at=self.metadata.get("trained_at_utc"),
            valid_domain_bounds=self._domain_bounds(),
            pole_statuses=pole_statuses,
            limitations=list(self.metadata.get("known_limitations") or []),
            error=self.load_error,
        )
