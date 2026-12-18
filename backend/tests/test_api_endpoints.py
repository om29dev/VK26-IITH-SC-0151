import asyncio
import json
from unittest.mock import AsyncMock, patch
from fastapi.testclient import TestClient
from app.ai.common import ModelUnavailable
from app.main import app, ingest_packet, mqtt_mgr


client = TestClient(app)


def test_ports_endpoint():
    response = client.get("/api/ports")
    assert response.status_code == 200
    data = response.json()
    assert "ports" in data
    assert "current_port" in data


def test_health_endpoint_reports_uptime_and_model_state():
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["uptime_seconds"] >= 0
    assert data["started_at"] > 0
    assert isinstance(data["forecast_model_loaded"], bool)


def test_forecast_evaluation_endpoint_is_not_shadowed_by_pole_route():
    response = client.get("/api/forecast/evaluation?threshold_cm=10")
    # 404 only when the offline audit has not been generated on this machine
    assert response.status_code in (200, 404)
    if response.status_code == 200:
        data = response.json()
        assert data["crossings_warned"] <= data["crossings_scored"]
        assert 0 <= data["false_warning_ratio"] <= 1


def test_telemetry_recent_endpoint():
    response = client.get("/api/telemetry/recent?limit=10")
    assert response.status_code == 200
    data = response.json()
    assert "data" in data
    assert isinstance(data["data"], list)


def test_mqtt_reconfigure_keeps_worker_running_and_triggers_reconnect():
    mqtt_mgr.is_running = True
    with patch.object(mqtt_mgr, "trigger_reconnect", wraps=mqtt_mgr.trigger_reconnect) as spy:
        response = client.post(
            "/api/mqtt/config",
            json={
                "host": "broker.local",
                "port": 1884,
                "topic": "niriksha/poles/+/telemetry",
            },
        )
        assert response.status_code == 200
        assert mqtt_mgr.is_running is True
        assert mqtt_mgr.host == "broker.local"
        assert mqtt_mgr.port == 1884
        spy.assert_called_once()


def test_alerts_assign_track_resolve_endpoints():
    sample_alert = {
        "id": 101,
        "pole_id": 1,
        "alert_type": "voltage_surge",
        "severity": "critical",
        "title": "Electrocution Hazard",
        "description": "Voltage > 5V",
        "trigger_value": 12.0,
        "unit": "V",
        "status": "ASSIGNED",
        "assigned_to": "Field Team A",
    }
    with patch("app.routers.alerts.assign_alert", new=AsyncMock(return_value=sample_alert)):
        resp = client.post("/api/alerts/101/assign", json={"assigned_to": "Field Team A", "notes": "Dispatching"})
        assert resp.status_code == 200
        assert resp.json()["alert"]["status"] == "ASSIGNED"
        assert resp.json()["alert"]["assigned_to"] == "Field Team A"

    in_prog = {**sample_alert, "status": "IN_PROGRESS"}
    with patch("app.routers.alerts.update_alert_status", new=AsyncMock(return_value=in_prog)):
        resp = client.patch("/api/alerts/101/status", json={"status": "IN_PROGRESS", "operator": "Field Team A"})
        assert resp.status_code == 200
        assert resp.json()["alert"]["status"] == "IN_PROGRESS"

    resolved = {**sample_alert, "status": "RESOLVED", "resolved_by": "Field Team A"}
    with patch("app.routers.alerts.resolve_alert", new=AsyncMock(return_value=resolved)):
        resp = client.post("/api/alerts/101/resolve", json={"resolved_by": "Field Team A"})
        assert resp.status_code == 200
        assert resp.json()["alert"]["status"] == "RESOLVED"


def test_ai_chat_falls_back_to_the_rule_engine():
    async def unavailable(*args, **kwargs):
        raise ModelUnavailable("not running")
        yield

    with (
        patch("app.ai.tools.get_recent_telemetry", new=AsyncMock(return_value=[])),
        patch("app.ai.tools.get_alerts", new=AsyncMock(return_value=[])),
        patch("app.routers.ai_assistant.chat_with_bedrock", new=unavailable),
        patch("app.routers.ai_assistant.save_chat_to_markdown"),
    ):
        resp = client.post("/api/ai/chat", json={"message": "Assess overall fleet health"})
    assert resp.status_code == 200
    events = [json.loads(line) for line in resp.text.splitlines()]
    assert "Fleet Condition" in events[0]["text"]
    assert events[-1] == {"type": "done", "engine": "Rule engine"}


def test_ingest_packet_populates_kalman_and_ml_fields():
    pkt = {
        "pole_id": 1,
        "source": "SERIAL:TEST",
        "voltage": 2.0,
        "water_depth": 40.0,
        "is_upright": True,
        "sensors": {
            "voltage": {"val": 2.0, "status": "CONNECTED", "unit": "V"},
            "water_depth": {"val": 40.0, "status": "CONNECTED", "unit": "cm"},
        },
    }
    with (
        patch("app.main.buffer_insert_telemetry", new=AsyncMock()),
        patch("app.main.ws_manager.broadcast", new=AsyncMock()),
        patch("app.main.store_alert", new=AsyncMock(return_value=("duplicate", None))),
    ):
        asyncio.run(ingest_packet(pkt))
    assert "anomaly_score" in pkt
    assert "is_ml_anomaly" in pkt
    assert pkt["voltage"] == 2.0
