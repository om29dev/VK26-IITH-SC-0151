---
name: mesh-sensor-telemetry
description: >-
  Hardware integration, painlessMesh communication protocols, read-only Arduino C++ firmware layout,
  sensor calibration (ZMPT101B, PZEM-004T, HC-SR04, SW-520D, DHT11, MPU6050), and gateway packet normalization.
---

# Microcontroller Mesh & Sensor Telemetry Skill

Documents the hardware sensor suite, painlessMesh RF topology, read-only firmware sketches in `firmware/`, and unified backend normalization.

## 1. Mesh Topology & Node Roles

- **Pole 1 (`firmware/pole1_sensor_node/pole1_sensor_node.ino`, 2300ms cadence):** `ZMPT101B` AC voltage leakage (`GPIO 34`), `HC-SR04` ultrasonic water depth (`TRIG 18`, `ECHO 19`), `SW-520D` tilt switch (`GPIO 27`). Note: emits stubbed `0.0` PZEM fields which `normalizer.py` maps to `NOT_CONNECTED`.
- **Pole 2 (`firmware/pole2_sensor_node/pole2_sensor_node.ino`, 2700ms cadence):** `PZEM-004T v3.0` power telemetry (`Serial2` RX `16`/TX `17`), `HC-SR04` water depth (`18`/`19`), `SW-520D` tilt switch (`27`).
- **Pole 3 (`firmware/pole3_gateway_hub/pole3_gateway_hub.ino`, 3000ms local cadence):** `painlessMesh` gateway hub forwarding `MESH_JSON:{...}\n` over USB UART (`115200` baud), plus local `MPU6050` 6-axis IMU (`SDA 32`, `SCL 33`, `0x68`). Legacy `MQ-135`/`MQ-7` raw ADC and `DHT11` environmental fields from Pole 3 are ignored by `normalizer.py`.

### Critical Rule: Firmware Read-Only Guardrail
Microcontroller `.ino` sketches inside [firmware/](../../../firmware/README.md) are **READ-ONLY** per `.agents/rules/firmware_lock.md`. Never modify `.ino` files unless explicitly authorized by the user. Perform all calibration filtering, kinematic derivation, and schema alignment in Python (`backend/app/protocols/normalizer.py` and `backend/app/analytics/`).

## 2. Unified Normalization (`normalizer.py`)

- Computes `pitch`, `roll`, and `tilt_angle` from accelerometer vectors (`accel_x`, `accel_y`, `accel_z`) via `compute_tilt_angles()`. The tilt switch and the angle are separate readings; never derive one from the other.
- Absent sensors on any node MUST receive `{"val": None, "status": "NOT_CONNECTED", "unit": ...}` in `packet["sensors"]` and `None` at the top level.
