"""
Software path check: firmware-format serial lines -> SerialManager read loop -> normalizer
-> ingest pipeline -> FloodCast -> WebSocket broadcast. Uses a pyserial loopback port, so it
proves the wiring, not the ESP32 hardware or radio link.
"""

import asyncio
import json
from unittest.mock import AsyncMock, patch, Mock

import serial

from app import main
from app.forecasting.flood_predictor import FloodCastService
from app.protocols.serial_manager import SerialManager

START = 1_700_000_000.0


def _lines():
    """Pole 1 and gateway lines as printed by the firmware; timestamps replace 35 min of waiting."""
    for i in range(0, 2100, 20):
        pole1 = {
            "pole_id": 1, "mesh_node_id": 111, "water_depth": round(2.0 + i / 300.0, 1),
            "is_upright": True, "voltage": 0.0, "current_a": 0.0, "power": 0.0, "energy": 0.0,
            "timestamp": START + i,
        }
        gateway = {"pole_id": 3, "mesh_node_id": 333, "accel_x": 0.0, "accel_y": 0.0,
                   "accel_z": 9.8, "timestamp": START + i + 1}
        yield f"MESH_JSON:{json.dumps(pole1)}\n"
        yield f"MESH_JSON:{json.dumps(gateway)}\n"


def test_serial_lines_reach_floodcast_and_websocket(tmp_path):
    service = FloodCastService(thresholds_path=tmp_path / "t.json", clock=lambda: START + 2081)
    assert service.load_model() is True
    broadcasts = []
    lines = list(_lines())

    async def run():
        manager = SerialManager(broadcast_callback=main.ingest_packet)
        port = serial.serial_for_url("loop://", timeout=0.2)
        manager.serial_inst, manager.port, manager.is_connected = port, "loop://", True
        task = asyncio.create_task(manager.run_loop())
        # The loopback buffer is small, so feed a line and wait for it to be consumed
        for n, line in enumerate(lines, start=1):
            port.write(line.encode())
            for _ in range(500):
                if len([b for b in broadcasts if b.get("type") == "telemetry"]) >= n:
                    break
                await asyncio.sleep(0.005)
        manager.stop()
        task.cancel()

    async def capture(message):
        broadcasts.append(dict(message))

    with (
        patch.object(main, "floodcast_service", service),
        patch.object(main.ws_manager, "broadcast", new=capture),
        patch.object(main, "buffer_insert_telemetry", new=AsyncMock()),
        patch.object(main, "store_alert", new=AsyncMock(return_value=("duplicate", None))),
        patch.object(main, "buffer_forecast", new=Mock()) as stored,
    ):
        asyncio.run(run())

    packets = [b for b in broadcasts if b.get("source") == "SERIAL:loop://"]
    assert len(packets) == len(lines)

    pole1 = [p["forecast"] for p in packets if p["node"]["uid"] == 1]
    assert pole1[0]["status"] == "WARMING_UP"
    assert pole1[-1]["status"] == "MODEL_READY"
    assert all(pole1[-1]["horizons"][h] is not None for h in ("5", "10", "15"))
    assert all("forecast" not in p and p["analysis"]["anomaly_score"] is None for p in packets if p["node"]["uid"] == 3)
    assert stored.call_count > 0
    assert service.get_pole_forecast(1).forecast_status == "MODEL_READY"
