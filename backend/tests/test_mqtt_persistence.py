"""MQTT broker settings saved in Settings survive a restart; the topic default is one value."""
from app.core.config import DEFAULT_MQTT_TOPIC
from app.core.runtime_settings import RuntimeSettingsStore
from app.protocols import mqtt_manager as mqtt_module
from app.protocols.mqtt_manager import MqttManager


def test_saved_broker_settings_are_restored(tmp_path, monkeypatch):
    monkeypatch.setattr(mqtt_module, "runtime_settings", RuntimeSettingsStore(tmp_path / "rs.json"))
    first = MqttManager(broadcast_callback=None)
    first.host, first.port, first.topic = "broker.example", 8883, "site/+/data"
    first.username, first.password = "ops", "s3cret"
    assert first.save_config() is True

    second = MqttManager(broadcast_callback=None)
    second.restore_config()
    assert (second.host, second.port, second.topic) == ("broker.example", 8883, "site/+/data")
    assert (second.username, second.password) == ("ops", "s3cret")


def test_env_example_topic_matches_the_code_default():
    from pathlib import Path
    example = Path(__file__).resolve().parents[1] / ".env.example"
    assert f"MQTT_TOPIC={DEFAULT_MQTT_TOPIC}" in example.read_text(encoding="utf-8").splitlines()
