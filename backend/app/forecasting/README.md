# NIRIKSHA FloodCast: Predictive Flood Intelligence for Electrical Safety

**NIRIKSHA FloodCast** is the water-level forecasting subsystem of **NIRIKSHA**. It uses a **single horizon-conditioned `xgboost.XGBRegressor`** model trained on real urban flood sensor telemetry to predict expected water depth **5, 10, and 15 minutes ahead** around monitored electrical utility poles.

Its purpose is early preventive intervention (such as prioritizing field isolation before rising floodwater reaches energized pole hardware), while remaining strictly decoupled from hardware electrical leakage detection (`ZMPT101B` / `PZEM-004T`) and structural tilt monitoring (`SW-520D` / `MPU6050`).

---

## 1. Why Single Horizon-Conditioned XGBoost?

- **Previous model:** v1 is archived in `models/floodcast/previous_v1/` for comparison.
- **Single model artifact (`floodcast_xgb.json`):** Accepts `forecast_horizon_minutes` (`5`, `10`, or `15`) directly as an input feature rather than training three separate models or using `MultiOutputRegressor`.
- **Tabular time-series efficiency:** Gradient-boosted decision trees handle non-linear flood escalation and flat-zero dry periods cleanly on CPU with sub-millisecond inference latency and native JSON serialization (no unsafe `pickle` files).
- **Coexistence with existing analytics:** FloodCast runs alongside, and never replaces, 1D Kalman filtering, streaming EWMA/CUSUM, `IsolationForest` multivariate anomaly scoring, and `MultiSensorFusionEngine` hazard rules.

---

## 2. Public Dataset & CC BY 4.0 Attribution

- **Dataset:** FloodSense street sign mounted flood depth sensor (NYU FloodNet)
- **Source URL:** https://zenodo.org/records/7245376
- **DOI:** `10.5281/zenodo.7245376`
- **License:** **CC BY 4.0**
- **Required Attribution:**
  > Challagonda, P., Mydlarz, C., Henaff, E., & Silverman, A. (2022). *FloodSense street sign mounted flood depth sensor* [Data set]. Zenodo. https://doi.org/10.5281/zenodo.7245376 (CC BY 4.0).

Raw dataset files (`FloodNet-data-export.csv` ~1.62 GiB / 6,383,119 rows and `metadata.csv`) and intermediate processed CSVs are stored locally under `backend/data/floodcast/` and excluded from version control via `.gitignore`.

---

## 3. Preprocessing Pipeline (`preprocessing.py`)

`FloodNet-data-export.csv` is streamed in bounded chunks (`chunksize=250,000`, never loaded whole into RAM):

1. Inspect and select `time`, `deployment_id`, `depth_proc_mm`, and `error_flag`.
2. Parse `time` strictly as UTC.
3. Exclude missing/invalid timestamps, empty `deployment_id`, negative/implausible depths (`< 0` or `> 5000 mm`), and non-zero `error_flag` records.
4. Preserve genuine `0.0 mm` dry-street observations and convert `depth_proc_mm` to centimetres (`depth_cm = depth_proc_mm / 10.0`).
5. Group strictly by `deployment_id`, sort chronologically, deduplicate timestamps, and resample to contiguous 5-minute UTC intervals via `median()`.
6. Do **not** interpolate across missing gaps and never cross deployment boundaries.

**Processed Dataset Statistics:**
- Raw CSV rows inspected: `6,383,119`
- Valid cleaned observations: `5,604,390`
- Resampled 5-minute buckets: `1,570,820` across `32` NYC sensor deployments (`58,694` non-zero flood buckets; observed range `0.0` to `236.2 cm`; span `2020-10-05` to `2022-10-21` UTC).

---

## 4. Features and target (`feature_engineering.py`, `windows.py`)

All inputs at time `t` come from seven contiguous 5-minute median windows covering the previous
35 minutes of one deployment/pole, plus the last and maximum reading inside the newest window:

- levels: newest median and lags of 5-30 min;
- rolling mean / max / min / std and the number of wet windows;
- rise rates over 5, 10, 15 and 30 min, and rise acceleration;
- `last_obs_cm`, `max_obs_cm` (a rise that began 2 minutes ago barely moves the median);
- `forecast_horizon_minutes` (5, 10 or 15).

The model predicts the **change** from the newest median; the forecast is that median plus the
change. A completely dry lookback forecasts dry. A "+h min" value is the expected median of the
5-minute window *ending* h minutes from now.

In training, windows are wall-clock buckets. Live, ESP32 packets are reduced to 1-minute medians
and windows are anchored at the newest reading, so a forecast updates continuously instead of
waiting for a bucket to close. `inference.predict_depths` is shared by evaluation, audit and service.

---

## 5. Model selection and measured results

One `XGBRegressor` (600 trees, depth 5, `min_child_weight=30`, learning rate 0.03, pseudo-Huber
slope 3), fitted only on rows with water somewhere in the lookback (an input-only filter).
Sample weights: 1 dry, 3 wet, 5 wet and changing >= 1 cm, 15 rising >= 0.5 cm/min.
Variants were compared on the validation split. The 15x rapid-rise weight was adopted after a
first test-set audit showed the unweighted model caught fewer threshold crossings than v1; it was
chosen on validation-period events, but the test figures below are therefore not fully blind.

Splits: chronological train/validation/test with a 45-minute purge gap on 25 deployments, plus
7 deployments never used for training. Run `python -m app.forecasting.audit` to regenerate.

### Wet rows, MAE / RMSE (cm)

| Split | Horizon | XGBoost v2 | XGBoost v1 | Persistence |
| :-- | :-- | :--: | :--: | :--: |
| Future period | 5 min | 1.19 / 5.32 | 1.49 / 5.76 | 1.17 / 6.25 |
| Future period | 10 min | 1.57 / 6.38 | 1.79 / 6.55 | 1.59 / 7.12 |
| Future period | 15 min | 1.92 / 7.33 | 2.07 / 7.31 | 1.94 / 8.02 |
| Unseen deployments | 5 min | 1.75 / 7.70 | 2.65 / 8.65 | 1.68 / 8.76 |
| Unseen deployments | 10 min | 2.31 / 9.47 | 3.12 / 9.92 | 2.29 / 10.63 |
| Unseen deployments | 15 min | 2.64 / 10.32 | 3.39 / 10.55 | 2.67 / 11.51 |

### MAE by realised behaviour, 15-minute horizon (cm)

| Regime | Future: v2 / v1 / pers. | Unseen: v2 / v1 / pers. |
| :-- | :--: | :--: |
| Rapid rise (>= 0.5 cm/min) | 22.7 / 25.3 / 28.0 | 31.3 / 34.4 / 41.0 |
| Slow rise (0.05-0.5) | 2.02 / 2.17 / 2.26 | 1.76 / 1.98 / 1.98 |
| Stable wet | 0.51 / 0.76 / 0.14 | 0.66 / 1.93 / 0.07 |
| Falling | 3.52 / 3.23 / 3.88 | 5.54 / 5.14 / 5.97 |

Rapid-rise errors remain tens of centimetres. Over all rows (96% dry) persistence still has the
lowest MAE.

**Why v1 had better wet RMSE but worse wet MAE than persistence:** 54-59% of wet rows barely move
(< 0.5 cm). Persistence is near-exact there (0.03-0.06 cm) while v1, predicting absolute depth with
step-shaped trees and a squared-error loss, was off by 0.8-1.8 cm with a negative bias. RMSE is
dominated by the few large jumps (the worst 1% of rows carry 60-90% of squared error), where v1
did better. Predicting the change with a Huber loss removes most of the flat-row error.

### Early warning, event level

A warning is a forecast reaching the threshold while the measured depth is still below it. A
crossing counts as detected if a warning was active in the 20 minutes before it; an episode is
false if no crossing follows within 20 minutes. Replayed on raw ~1-minute observations.

| Threshold | Split | Detected | False episodes | Median lead |
| :-- | :-- | :--: | :--: | :--: |
| 10 cm | Future | 40 of 100 | 592 of 640 (92%) | 7.4 min |
| 10 cm | Unseen | 43 of 112 | 669 of 714 (94%) | 18 min |
| 20 cm | Future | 21 of 58 | 211 of 237 (89%) | 9.1 min |
| 20 cm | Unseen | 20 of 80 | 309 of 319 (97%) | 20 min |

Lead time is capped at the 20-minute window, and with this many episodes some "detections" are
likely coincidence, so read lead times as optimistic. The v1 model on the same rolling windows
detected 22 of 100 and 28 of 112 at 10 cm. Simple rate-of-rise extrapolation detects more on the
future period (51 of 100) with even more false episodes, and far fewer on unseen sites (16 of 112).

**Conclusion: the warnings are advisory only.** Most crossings are missed and most warnings are
false; do not drive isolation or alarms from the forecast alone.

### Unseen sites

5-fold leave-deployments-out over all 32 deployments (wet rows, pooled): v2 2.03 / 7.78 cm against
persistence 2.12 / 8.68 cm. Of 18 deployments with >= 200 wet rows, v2 has lower RMSE than
persistence on 17 and lower MAE on 12. Deployments share storms, so this tests new locations in
the same city and period, not a new climate or new hardware.

### Sampling interval

FloodNet sensors report every ~63 s (a quarter of intervals are >= 4 min). 57% of 10 cm crossings
(72-79% at 20-30 cm) go from first water to threshold in under 3 minutes; some are probably objects
under the sensor rather than water, which the data cannot distinguish. No water-level history can
anticipate those. Adding 1-minute lag features changed validation wet RMSE only from 7.114 to
7.104 cm, so features stay at 5 minutes. What did matter was not waiting for bucket boundaries:
at 10 cm, rolling windows detect 40 of 100 crossings against 31 of 92 for wall-clock buckets.

---

## 6. Reproducible Commands

Run from `backend/`:

```powershell
# 1. Stream-download Zenodo dataset (with Range resume & MD5 verification) and inspect headers
.\.venv\Scripts\python.exe -m app.forecasting.dataset_loader

# 2. Preprocess raw CSV into 5-min median buckets & train single XGBRegressor
.\.venv\Scripts\python.exe -m app.forecasting.train_model

#    (Or retrain quickly reusing existing 5-min processed CSV)
.\.venv\Scripts\python.exe -m app.forecasting.train_model --reuse-processed

# 3. Full audit: regimes, threshold skill, lead time, unseen deployments
.\.venv\Scripts\python.exe -m app.forecasting.audit

# 4. Print saved evaluation metrics (or re-score against processed CSV)
.\.venv\Scripts\python.exe -m app.forecasting.evaluation
.\.venv\Scripts\python.exe -m app.forecasting.evaluation --processed-csv data/floodcast/processed/floodnet_5min_resampled.csv
```

---

## 7. Backend & Frontend Runtime Integration

- **Backend Startup (`backend/app/main.py`):** `FloodCastService` loads `backend/models/floodcast/floodcast_xgb.json` once during FastAPI `lifespan`, ensures the additive `flood_forecasts` PostgreSQL table exists, and hydrates recent 5-minute buckets from `get_recent_telemetry(limit=3000)`.
- **Live Ingestion:** ESP32 packets (~2.3s on Pole 1, ~2.7s on Pole 2) are kept for 65 minutes and summarised into rolling 5-minute medians. Forecasts need about 30 minutes of continuous data (`WARMING_UP` until then). A gap breaks the window (`INSUFFICIENT_HISTORY`), and after 60 s without a reading the forecast is withdrawn as stale. A measured depth at or above the site threshold warns immediately, whatever the forecast status.
- **API Endpoints:**
  - `GET /api/forecast/status`
  - `GET /api/forecast/{pole_id}`
  - `GET /api/forecast/{pole_id}/history`
  - `GET /api/forecast/thresholds` & `POST /api/forecast/thresholds`
- **WebSocket:** Each telemetry packet broadcast includes `flood_forecast` (`{ status, horizons: { "5", "10", "15" }, ... }`).
- **Dashboard:** `FloodCastPanel.tsx` renders **`FLOODCAST, Predictive Water-Level Monitoring`** with observed vs dashed forecast curves and configurable per-pole site warning thresholds.

---

## 8. Known Limitations & Electrical Safety Boundaries

1. **Geographic & hardware domain shift:** Model weights were trained on NYC street-sign ultrasonic deployments, **not** physical NIRIKSHA ESP32 nodes. The model is **not** field-validated until evaluated against local physical telemetry.
   The firmware reports `0.0 cm` when the ultrasonic echo times out, so a failed reading is indistinguishable from a dry street.
2. **No electrical labels in FloodNet:** FloodCast forecasts water depth only, never electrocution probability.
3. **Electrical sensing boundaries:**
   - **One voltage rule for every pole:** any reading above 5 V raises a critical alert, whether it comes from a ZMPT101B or a PZEM-004T. The Pole 1 firmware reports 0 V below `NOISE_CUTOFF = 1100` ADC counts, so `0.0V` does **not** guarantee floodwater is electrically safe.
4. **Out-of-domain guarding:** Inputs outside `[0.0, 155.5] cm` or `|rise_rate_5m| > 21.3 cm/min` are flagged `OUT_OF_DOMAIN` with predictions suppressed.
