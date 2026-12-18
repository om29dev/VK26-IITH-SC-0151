---
trigger: model_decision
description: Dont follow this rule for documentation
---

# Code Quality and Production Standards

## Structured Layered Architecture
- Organize backend and frontend modules cleanly by domain and single responsibility without arbitrary line-count caps:
  - Configuration & settings: `app/core/`
  - Persistence & queries: `app/db/`
  - Ingestion protocols: `app/protocols/`
  - Signal processing & ML anomaly detection: `app/analytics/`
  - AI diagnostics & Bedrock integration: `app/ai/`
  - REST & WebSocket endpoints: `app/routers/`

## Production Protocols (No Mock / Simulation)
- Mock simulation loops and synthetic data generators are strictly disallowed in active production runtimes.
- System ingestion accepts telemetry exclusively through:
  1. Physical Serial COM gateways (`pyserial`)
  2. Industrial MQTT brokers (`aiomqtt`)

## Algorithmic & ML Telemetry Processing
- Incoming sensor readings flow through:
  1. 1D Kalman noise filtering (smoothing noisy ultrasonic water depth and electrical readings).
  2. Streaming statistical anomaly detection (EWMA dynamic baseline, Z-score surge flagging, CUSUM drift detection).
  3. `scikit-learn` Isolation Forest multivariate anomaly scoring.
  4. Multi-sensor hazard fusion (electrocution risk indexing and structural tilt debounce).

## Human-Grade Craftsmanship
- Avoid robotic AI boilerplate comments.
- Code should be written idiomatically, defensively, and concisely.
- Maintain strict typing, robust error recovery, and clear architectural documentation.
