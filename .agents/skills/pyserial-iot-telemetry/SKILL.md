---
name: pyserial-iot-telemetry
description: >-
  Robust serial (COM port) communication, PySerial fault tolerance, auto-reconnection,
  packet parsing, and baud rate handling for hardware telemetry ingestion.
---

# PySerial Hardware Ingestion & Fault Tolerance Skill

Patterns for reading ESP32 gateway USB UART streams in [serial_manager.py](../../../backend/app/protocols/serial_manager.py) without crashing the backend on disconnects.

## Core Operational Principles

1. **Zero-Crash Fault Tolerance:**
   - Wrap port opens and reads in `try/except (serial.SerialException, OSError, PermissionError, UnicodeDecodeError)`.
   - On disconnect, close dangling handles, update `is_connected = False`, wait 2 seconds, rescan ports (`serial.tools.list_ports.comports()`), and retry automatically.
2. **Buffer Purging:**
   - Call `ser.reset_input_buffer()` upon opening the COM port (`115200` baud) so partial initial frames are discarded cleanly.
3. **Non-Blocking I/O:**
   - Execute blocking `pyserial` reads via `loop.run_in_executor` (`SerialManager.run_loop()`), keeping FastAPI's async event loop responsive.
4. **Gateway Parsing (`MESH_JSON:`):**
   - Extract lines starting with `MESH_JSON:` or `{`, parse JSON safely, and pass to `normalize_mesh_packet()` in [normalizer.py](../../../backend/app/protocols/normalizer.py).
   - Never introduce synthetic/mock streams into production code; unit tests validate parsing via deterministic fixture dicts.
