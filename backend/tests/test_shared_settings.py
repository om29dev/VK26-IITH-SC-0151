import asyncio
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.core.runtime_settings import RuntimeSettingsStore
from app.forecasting.flood_predictor import FloodCastService
from app.main import app
from app.protocols.serial_manager import SerialManager


def test_serial_manager_persists_and_restores_from_db(tmp_path):
    store = RuntimeSettingsStore(tmp_path / "runtime_settings.json")
    mgr = SerialManager(port="COM1", baudrate=115200)
    mgr.set_port("COM9", 57600)

    with patch("app.protocols.serial_manager.runtime_settings", store):
        assert mgr.save_config() is True
        restarted = SerialManager(port="COM1", baudrate=115200)
        restarted.restore_config()
        assert restarted.port == "COM9"
        assert restarted.baudrate == 57600

    async def restore_db():
        other = SerialManager(port="COM1", baudrate=115200)
        with patch("app.db.settings_repo.get_setting", AsyncMock(return_value={"port": "COM12", "baudrate": 230400})):
            await other.restore_config_from_db()
        assert other.port == "COM12"
        assert other.baudrate == 230400

    asyncio.run(restore_db())


def test_flood_thresholds_restore_from_db(tmp_path):
    service = FloodCastService(
        model_path=tmp_path / "missing.json",
        metadata_path=tmp_path / "missing_meta.json",
        thresholds_path=tmp_path / "thresholds.json",
    )

    async def run():
        with patch(
            "app.db.settings_repo.get_setting",
            AsyncMock(return_value={"default_threshold_cm": 22.5, "pole_thresholds_cm": {"4": 14.0}}),
        ):
            await service.restore_thresholds_from_db()
        assert service.get_default_threshold() == 22.5
        assert service.limit_for(4) == 14.0
        assert service.limit_for(5) == 22.5

    asyncio.run(run())


def test_settings_endpoints_broadcast_changes(tmp_path):
    store = RuntimeSettingsStore(tmp_path / "runtime_settings.json")
    broadcasts = []

    async def fake_broadcast(payload):
        broadcasts.append(payload)

    with (
        TestClient(app) as client,
        patch("app.connection_manager.ws_manager.broadcast", side_effect=fake_broadcast),
        patch("app.routers.ai_assistant.runtime_settings", store),
        patch("app.routers.ai_assistant.set_setting", AsyncMock(return_value=True)),
        patch("app.routers.ai_assistant.get_setting", AsyncMock(return_value=None)),
        patch("app.protocols.serial_manager.runtime_settings", store),
        patch("app.protocols.mqtt_manager.runtime_settings", store),
    ):
        res = client.post("/api/ports/config", json={"port": "COM8", "baudrate": 115200})
        assert res.status_code == 200
        assert any(b.get("type") == "PORTS_CHANGED" and b.get("current_port") == "COM8" for b in broadcasts)

        res = client.post("/api/mqtt/config", json={"host": "mqtt.shared", "port": 1883, "topic": "site/#", "password": "secret"})
        assert res.status_code == 200
        mqtt_events = [b for b in broadcasts if b.get("type") == "MQTT_CHANGED"]
        assert mqtt_events and mqtt_events[-1]["host"] == "mqtt.shared"
        assert "password" not in mqtt_events[-1]

        res = client.post("/api/forecast/thresholds", json={"pole_id": None, "warning_threshold_cm": 18.0})
        assert res.status_code == 200
        thresh_events = [b for b in broadcasts if b.get("type") == "THRESHOLDS_CHANGED"]
        assert thresh_events and thresh_events[-1]["default_threshold_cm"] == 18.0

        res = client.post("/api/ai/settings", json={"provider": "ollama", "ollama_host": "http://localhost:11434", "ollama_model": "llama3"})
        assert res.status_code == 200
        ai_events = [b for b in broadcasts if b.get("type") == "AI_SETTINGS_CHANGED"]
        assert ai_events and ai_events[-1]["provider"] == "ollama"
