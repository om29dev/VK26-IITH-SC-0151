import asyncio
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch, Mock

import numpy as np
import pandas as pd
from fastapi.testclient import TestClient

from app.forecasting.evaluation import evaluate_predictions_by_horizon
from app.forecasting.feature_engineering import (
    FEATURE_NAMES,
    REQUIRED_HISTORY_BUCKETS,
    build_supervised_examples_for_deployment,
    compute_feature_dict,
)
from app.forecasting.windows import rolling_window_grid, rolling_windows
from app.forecasting.flood_predictor import FloodCastService
from app.forecasting.model_loader import DEFAULT_METADATA_PATH, DEFAULT_MODEL_PATH, load_floodcast_artifacts
from app.forecasting.preprocessing import clean_raw_chunk, resample_deployment_5min
from app.forecasting.train_model import split_deployments_and_time
from app.main import app, floodcast_service, ingest_packet


def test_clean_raw_chunk_unit_conversion_and_filtering():
    raw = pd.DataFrame(
        [
            {"time": "2022-07-01T10:00:00Z", "deployment_id": "dep_a", "depth_proc_mm": 0.0, "error_flag": 0.0},
            {"time": "2022-07-01T10:02:00Z", "deployment_id": "dep_a", "depth_proc_mm": 185.0, "error_flag": 0.0},
            {"time": "2022-07-01T10:03:00Z", "deployment_id": "dep_a", "depth_proc_mm": -10.0, "error_flag": 0.0},
            {"time": "2022-07-01T10:04:00Z", "deployment_id": "dep_a", "depth_proc_mm": 50.0, "error_flag": 1.0},
            {"time": "invalid-time", "deployment_id": "dep_a", "depth_proc_mm": 50.0, "error_flag": 0.0},
            {"time": "2022-07-01T10:05:00Z", "deployment_id": "dep_a", "depth_proc_mm": None, "error_flag": 0.0},
        ]
    )
    cleaned = clean_raw_chunk(raw)
    assert len(cleaned) == 2
    assert cleaned["depth_cm"].tolist() == [0.0, 18.5]
    assert str(cleaned["time"].dt.tz) == "UTC"


def test_resample_orders_deduplicates_and_preserves_gaps():
    df = pd.DataFrame(
        [
            {"deployment_id": "dep_a", "time": pd.Timestamp("2022-07-01T10:04:00Z"), "depth_cm": 12.0},
            {"deployment_id": "dep_a", "time": pd.Timestamp("2022-07-01T10:01:00Z"), "depth_cm": 10.0},
            {"deployment_id": "dep_a", "time": pd.Timestamp("2022-07-01T10:01:00Z"), "depth_cm": 14.0},
            # Long 2-hour gap must NOT be interpolated
            {"deployment_id": "dep_a", "time": pd.Timestamp("2022-07-01T12:00:00Z"), "depth_cm": 20.0},
        ]
    )
    res = resample_deployment_5min(df, max_short_gap_buckets=0)
    assert len(res) == 2
    assert res["bucket_utc"].iloc[0] == pd.Timestamp("2022-07-01T10:00:00Z")
    # Duplicate 10:01 kept last (14.0), median with 10:04 (12.0) = 13.0
    assert res["depth_cm"].iloc[0] == 13.0
    assert res["bucket_utc"].iloc[1] == pd.Timestamp("2022-07-01T12:00:00Z")


def test_feature_engineering_no_future_leakage_and_deployment_isolation():
    base = pd.Timestamp("2022-07-01T00:00:00Z")
    dep_a = pd.DataFrame(
        [
            {"deployment_id": "dep_a", "bucket_utc": base + pd.Timedelta(minutes=5 * i), "depth_cm": float(i * 2)}
            for i in range(12)
        ]
    )
    dep_b = pd.DataFrame(
        [
            {"deployment_id": "dep_b", "bucket_utc": base + pd.Timedelta(minutes=5 * i), "depth_cm": 100.0}
            for i in range(12)
        ]
    )

    sup_a = build_supervised_examples_for_deployment(dep_a)
    sup_b = build_supervised_examples_for_deployment(dep_b)
    assert not sup_a.empty
    assert set(sup_a["deployment_id"]) == {"dep_a"}
    assert set(sup_b["deployment_id"]) == {"dep_b"}

    # Mutate future target values beyond index 6 and verify row at index 6 features do NOT change
    dep_a_mut = dep_a.copy()
    dep_a_mut.loc[7:, "depth_cm"] = 999.0
    sup_a_mut = build_supervised_examples_for_deployment(dep_a_mut)

    t_pred = base + pd.Timedelta(minutes=30)
    orig_row = sup_a[(sup_a["prediction_timestamp"] == t_pred) & (sup_a["forecast_horizon_minutes"] == 5.0)].iloc[0]
    mut_row = sup_a_mut[(sup_a_mut["prediction_timestamp"] == t_pred) & (sup_a_mut["forecast_horizon_minutes"] == 5.0)].iloc[0]
    for col in FEATURE_NAMES:
        assert orig_row[col] == mut_row[col]
    assert mut_row["target_depth_cm"] == 999.0


def test_chronological_split_enforces_purge_gap():
    base = pd.Timestamp("2022-01-01T00:00:00Z")
    rows = []
    for dep_idx in range(6):
        dep_df = pd.DataFrame(
            [
                {
                    "deployment_id": f"dep_{dep_idx}",
                    "bucket_utc": base + pd.Timedelta(minutes=5 * i),
                    "depth_cm": float(i % 20),
                }
                for i in range(300)
            ]
        )
        rows.append(build_supervised_examples_for_deployment(dep_df))
    sup = pd.concat(rows, ignore_index=True)
    splits = split_deployments_and_time(sup)
    assert set(splits["train"]["deployment_id"]).isdisjoint(set(splits["held_out_test"]["deployment_id"]))
    assert splits["train"]["target_timestamp"].max() < splits["val"]["prediction_timestamp"].min()
    assert splits["val"]["target_timestamp"].max() < splits["chrono_test"]["prediction_timestamp"].min()


def test_single_xgboost_model_loads_and_predicts_all_horizons():
    model, metadata, err = load_floodcast_artifacts(DEFAULT_MODEL_PATH, DEFAULT_METADATA_PATH)
    assert err is None
    assert model is not None
    assert metadata["estimator_class"] == "xgboost.XGBRegressor"
    assert metadata["single_horizon_conditioned_model"] is True
    assert metadata["feature_names"] == FEATURE_NAMES

    depths = [10.0, 12.0, 14.0, 16.0, 18.0, 20.0, 22.0]
    X = np.array(
        [[compute_feature_dict(depths, h)[name] for name in FEATURE_NAMES] for h in (5, 10, 15)],
        dtype=np.float32,
    )
    preds = model.predict(X)
    assert len(preds) == 3
    assert all(np.isfinite(preds))


def test_predictor_warmup_sensor_unavailable_and_ood_behavior(tmp_path):
    svc = FloodCastService(
        model_path=DEFAULT_MODEL_PATH,
        metadata_path=DEFAULT_METADATA_PATH,
        thresholds_path=tmp_path / "site_thresholds.json",
    )
    assert svc.load_model() is True

    # 1. Gateway pole without water sensor -> SENSOR_UNAVAILABLE
    resp_p3, ws_p3 = svc.process_packet(
        {
            "pole_id": 3,
            "timestamp": 1_700_000_000.0,
            "water_depth": None,
            "sensors": {"water_depth": {"val": None, "status": "NOT_CONNECTED", "unit": "cm"}},
        }
    )
    assert resp_p3.forecast_status == "SENSOR_UNAVAILABLE"
    assert ws_p3.horizons == {"5": None, "10": None, "15": None}

    # 2. Pole 1 warming up across first 6 five-minute buckets -> WARMING_UP (never fake numbers)
    base_ts = 1_700_000_100.0
    for i in range(REQUIRED_HISTORY_BUCKETS - 1):
        resp_warm, _ = svc.process_packet(
            {
                "pole_id": 1,
                "timestamp": base_ts + i * 300.0,
                "water_depth": 5.0 + i,
                "sensors": {"water_depth": {"val": 5.0 + i, "status": "CONNECTED", "unit": "cm"}},
            }
        )
        assert resp_warm.forecast_status == "WARMING_UP"
        assert resp_warm.forecast.five_minutes is not None

    # 3. 7th contiguous bucket -> MODEL_READY with 5/10/15m forecasts
    resp_ready, ws_ready = svc.process_packet(
        {
            "pole_id": 1,
            "timestamp": base_ts + (REQUIRED_HISTORY_BUCKETS - 1) * 300.0,
            "water_depth": 12.0,
            "sensors": {"water_depth": {"val": 12.0, "status": "CONNECTED", "unit": "cm"}},
        }
    )
    assert resp_ready.forecast_status == "MODEL_READY"
    assert resp_ready.forecast.five_minutes is not None
    assert resp_ready.forecast.ten_minutes is not None
    assert resp_ready.forecast.fifteen_minutes is not None
    assert ws_ready.status == "MODEL_READY"

    # 4. Invalid negative depth -> OUT_OF_DOMAIN
    resp_neg, _ = svc.process_packet(
        {
            "pole_id": 1,
            "timestamp": base_ts + REQUIRED_HISTORY_BUCKETS * 300.0,
            "water_depth": -5.0,
            "sensors": {"water_depth": {"val": -5.0, "status": "CONNECTED", "unit": "cm"}},
        }
    )
    assert resp_neg.forecast_status == "OUT_OF_DOMAIN"
    assert resp_neg.forecast.five_minutes is None

    # 5. Huge depth exceeding training domain -> OUT_OF_DOMAIN
    resp_huge, _ = svc.process_packet(
        {
            "pole_id": 1,
            "timestamp": base_ts + REQUIRED_HISTORY_BUCKETS * 300.0,
            "water_depth": 999.0,
            "sensors": {"water_depth": {"val": 999.0, "status": "CONNECTED", "unit": "cm"}},
        }
    )
    assert resp_huge.forecast_status == "OUT_OF_DOMAIN"
    assert len(resp_huge.out_of_domain_reasons) >= 1

    # 6. Model unavailable -> MODEL_UNAVAILABLE without crashing
    svc_missing = FloodCastService(
        model_path=Path(tmp_path / "missing.json"),
        metadata_path=Path(tmp_path / "missing_meta.json"),
        thresholds_path=tmp_path / "site_thresholds_2.json",
    )
    assert svc_missing.load_model() is False
    resp_unavail, _ = svc_missing.process_packet(
        {
            "pole_id": 1,
            "timestamp": base_ts,
            "water_depth": 10.0,
            "sensors": {"water_depth": {"val": 10.0, "status": "CONNECTED", "unit": "cm"}},
        }
    )
    assert resp_unavail.forecast_status == "MODEL_UNAVAILABLE"


def test_forecast_api_endpoints_and_ingest_fault_isolation():
    client = TestClient(app)
    floodcast_service.load_model()

    status_resp = client.get("/api/forecast/status")
    assert status_resp.status_code == 200
    status_json = status_resp.json()
    assert status_json["model_loaded"] is True
    assert status_json["horizons_minutes"] == [5, 10, 15]

    p1_resp = client.get("/api/forecast/1")
    assert p1_resp.status_code == 200
    assert "forecast" in p1_resp.json()

    hist_resp = client.get("/api/forecast/1/history")
    assert hist_resp.status_code == 200
    assert "observed_5min_buckets" in hist_resp.json()

    # Configure site threshold and reset cleanly after
    thresh_resp = client.post("/api/forecast/thresholds", json={"pole_id": 1, "warning_threshold_cm": 30.0})
    assert thresh_resp.status_code == 200
    assert thresh_resp.json()["pole_thresholds_cm"]["1"] == 30.0
    client.post("/api/forecast/thresholds", json={"pole_id": 1, "warning_threshold_cm": None})

    # Ingest packet attaches flood_forecast to broadcast
    pkt = {
        "pole_id": 1,
        "source": "SERIAL:TEST",
        "timestamp": datetime.now(timezone.utc).timestamp(),
        "voltage": 12.5,
        "water_depth": 20.0,
        "is_upright": True,
        "sensors": {
            "voltage": {"val": 12.5, "status": "CONNECTED", "unit": "V"},
            "water_depth": {"val": 20.0, "status": "CONNECTED", "unit": "cm"},
        },
    }
    with (
        patch("app.main.buffer_insert_telemetry", new=AsyncMock()),
        patch("app.main.ws_manager.broadcast", new=AsyncMock()) as mock_ws,
        patch("app.main.store_alert", new=AsyncMock(return_value=("duplicate", None))) as mock_alert,
        patch("app.main.buffer_forecast", new=Mock()),
    ):
        asyncio.run(ingest_packet(pkt))
        assert "flood_forecast" in pkt
        assert mock_alert.called
        assert mock_ws.called

    # Failure in FloodCast MUST NOT break electrical alerts, DB buffer, or WebSocket broadcast
    pkt_fault = {
        "pole_id": 1,
        "source": "SERIAL:TEST",
        "timestamp": datetime.now(timezone.utc).timestamp(),
        "voltage": 11.0,
        "water_depth": 25.0,
        "is_upright": True,
        "sensors": {
            "voltage": {"val": 11.0, "status": "CONNECTED", "unit": "V"},
            "water_depth": {"val": 25.0, "status": "CONNECTED", "unit": "cm"},
        },
    }
    with (
        patch.object(floodcast_service, "process_packet", side_effect=RuntimeError("Simulated predictor failure")),
        patch("app.main.buffer_insert_telemetry", new=AsyncMock()) as mock_buf,
        patch("app.main.ws_manager.broadcast", new=AsyncMock()) as mock_ws,
        patch("app.main.store_alert", new=AsyncMock(return_value=("duplicate", None))) as mock_alert,
    ):
        asyncio.run(ingest_packet(pkt_fault))
        assert mock_alert.called
        assert mock_buf.called
        assert mock_ws.called
        assert pkt_fault["flood_forecast"]["status"] == "MODEL_UNAVAILABLE"


def test_evaluation_metrics_helper():
    df_eval = pd.DataFrame(
        [
            {"current_depth_cm": 10.0, "rise_rate_5m": 1.0, "forecast_horizon_minutes": 5.0, "target_depth_cm": 15.0},
            {"current_depth_cm": 10.0, "rise_rate_5m": 1.0, "forecast_horizon_minutes": 10.0, "target_depth_cm": 20.0},
        ]
    )
    preds = np.array([14.0, 19.0], dtype=float)
    metrics = evaluate_predictions_by_horizon(df_eval, preds, horizons=(5, 10))
    assert metrics["5m"]["xgboost"]["mae_cm"] == 1.0
    assert metrics["10m"]["persistence_baseline"]["mae_cm"] == 10.0


def _packet(pole_id, ts, depth):
    return {
        "pole_id": pole_id,
        "timestamp": ts,
        "water_depth": depth,
        "sensors": {"water_depth": {"val": depth, "status": "CONNECTED", "unit": "cm"}},
    }


def test_live_windows_match_offline_replay_grid():
    rng = np.random.default_rng(7)
    times = np.cumsum(rng.integers(2, 200, size=900)) + 1_700_000_000
    depths = np.round(rng.uniform(0.0, 40.0, size=900), 1)
    decision_s, windows, last_obs, max_obs = rolling_window_grid(times, depths)

    checked = 0
    for idx in range(40, len(decision_s), 137):
        now = decision_s[idx]
        seen = times <= now
        if not seen.any() or times[seen][-1] != now or np.isnan(windows[idx]).any():
            continue
        live = rolling_windows(times[seen], depths[seen])
        np.testing.assert_allclose(live.medians, windows[idx])
        assert live.last_obs_cm == last_obs[idx] and live.max_obs_cm == max_obs[idx]
        checked += 1

    # Grid minutes rarely coincide with a sample; anchor extra checks exactly on samples
    aligned = (times // 60) * 60
    decision_s, windows, last_obs, max_obs = rolling_window_grid(aligned, depths)
    for idx in range(40, len(decision_s), 23):
        seen = aligned <= decision_s[idx]
        if aligned[seen][-1] != decision_s[idx] or np.isnan(windows[idx]).any():
            continue
        live = rolling_windows(aligned[seen], depths[seen])
        np.testing.assert_allclose(live.medians, windows[idx])
        assert live.last_obs_cm == last_obs[idx] and live.max_obs_cm == max_obs[idx]
        checked += 1
    assert checked >= 10


def test_dry_history_forecasts_dry_and_stale_telemetry_is_withdrawn(tmp_path):
    now = {"t": 1_700_000_000.0}
    svc = FloodCastService(thresholds_path=tmp_path / "t.json", clock=lambda: now["t"])
    assert svc.load_model() is True

    for i in range(0, 1900, 20):
        now["t"] = 1_700_000_000.0 + i
        resp, _ = svc.process_packet(_packet(1, now["t"], 0.0))
    assert resp.forecast_status == "MODEL_READY"
    assert resp.forecast.fifteen_minutes == 0.0

    now["t"] += 120
    stale = svc.get_pole_forecast(1)
    assert stale.forecast_status == "INSUFFICIENT_HISTORY"
    assert stale.data_quality == "STALE"
    assert stale.forecast.five_minutes is None


def test_measured_depth_above_threshold_warns_during_warmup(tmp_path):
    svc = FloodCastService(thresholds_path=tmp_path / "t.json")
    assert svc.load_model() is True
    svc.set_site_threshold(1, 10.0)

    resp, _ = svc.process_packet(_packet(1, 1_700_000_000.0, 25.0))

    assert resp.forecast_status == "WARMING_UP"
    assert resp.escalation_warning is True
    assert resp.threshold_breach_horizon_minutes == 0

