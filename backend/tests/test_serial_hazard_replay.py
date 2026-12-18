"""Firmware-format serial lines -> SerialManager -> ingest pipeline -> critical voltage alert on the WebSocket."""
import asyncio
import json
from unittest.mock import AsyncMock, Mock, patch

import serial

from app import main
from app.db import connection
from app.protocols.serial_manager import SerialManager

START = 1_700_000_000.0


def _line(i, voltage):
    packet = {
        "pole_id": 1, "mesh_node_id": 111, "water_depth": 3.0, "is_upright": True,
        "voltage": voltage, "current_a": 0.1, "power": 0.0, "energy": 0.0,
        "timestamp": START + i,
    }
    return f"MESH_JSON:{json.dumps(packet)}\n"


def test_serial_overvoltage_lines_raise_a_critical_alert(monkeypatch):
    assert connection.get_pool() is None
    for name in ("kalman_bank", "anomaly_bank", "isolation_forest_bank", "fusion_engine", "unsaved_alerts"):
        monkeypatch.setattr(main, name, type(getattr(main, name))())
    monkeypatch.setattr(main, "_recent_messages", {})
    main.floodcast_service.reset_history()
    lines = [_line(i, v) for i, v in enumerate([0.0, 0.0, 12.0, 12.5, 12.0], start=1)]
    broadcasts = []

    async def capture(message):
        broadcasts.append(dict(message))

    async def run():
        manager = SerialManager(broadcast_callback=main.ingest_packet)
        port = serial.serial_for_url("loop://", timeout=0.2)
        manager.serial_inst, manager.port, manager.is_connected = port, "loop://", True
        task = asyncio.create_task(manager.run_loop())
        for n, line in enumerate(lines, start=1):
            port.write(line.encode())
            for _ in range(500):
                if len([b for b in broadcasts if b.get("type") == "telemetry"]) >= n:
                    break
                await asyncio.sleep(0.005)
        manager.stop()
        task.cancel()

    with (
        patch.object(main.ws_manager, "broadcast", new=capture),
        patch.object(main, "buffer_insert_telemetry", new=AsyncMock()),
        patch.object(main, "buffer_forecast", new=Mock()),
        patch.object(main.mqtt_mgr, "publish_alert", new=AsyncMock()),
        patch.object(main, "enqueue_critical_alert", new=AsyncMock()),
    ):
        asyncio.run(run())

    alerts = [b["alert"] for b in broadcasts if b.get("type") == "NEW_ALERT"]
    assert len(alerts) == 1
    assert alerts[0]["alert_type"] == "voltage_surge" and alerts[0]["severity"] == "critical"
    assert alerts[0]["pole_id"] == 1
