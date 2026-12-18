---
name: ml-anomaly-fusion
description: >-
  Analytics and hazard detection pipeline combining 1D Kalman smoothing, EWMA/CUSUM streaming
  statistics, scikit-learn IsolationForest scoring, 6-axis IMU tilt kinematics, and multi-sensor hazard fusion.
---

# ML Anomaly & Hazard Fusion Skill

Documents `backend/app/analytics/` and its test coverage under `backend/tests/`.

## Pipeline Stages (Executed in `backend/app/main.py:ingest_packet`)

1. **1D Kalman Smoothing (`kalman.py`):**
   - Smooths `water_depth`, `voltage`, and `current_a` per pole using sensor-tuned Q/R variances.
   - Synchronizes smoothed values back into `packet["sensors"][key]["val"]` so WebSocket clients and PostgreSQL match.

2. **Streaming Statistical Anomaly Detection (`anomaly.py`):**
   - `StreamingEWMA` + `CUSUMDriftDetector` tracks dynamic baseline mean/variance and flags Z-score spikes (`>= 3.0` sigma) or cumulative drifts on `voltage`.

3. **Unsupervised ML Anomaly Scoring (`isolation_forest.py`):**
   - `PoleIsolationForestBank` runs `sklearn.ensemble.IsolationForest` per `pole_id` over a bounded sliding window (`[voltage, water_depth, current_a, tilt_angle]`).
   - Applies deterministic sub-LSB noise (`_stabilize_constant_channels`) only to zero-variance channels so steady idle sensors (e.g. constant `0.0V`) still form tight decision boundaries and immediately flag sudden spikes.
   - Scores incoming packets against the existing baseline before appending to the window and refitting periodically, populating `anomaly_score` (`[0.0, 1.0]`) and `is_ml_anomaly` (`bool`).

4. **IMU Tilt Kinematics & Hazard Fusion (`tilt_kinematics.py`, `fusion_engine.py`):**
   - Computes `pitch`, `roll`, and `tilt_angle` from accelerometer vectors.
   - Evaluates composite Electrocution Risk Index (`voltage` + `water_depth` submersion factor) and debounced tilt (switch or angle, never derived from each other). Limits live in `app/core/hazards.py`.
   - Deduplicated alerts persist via `record_alert_if_new()` into the **Assign -> Track -> Resolve** workflow.
