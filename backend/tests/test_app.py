"""The whole application: every route, the ingest pipeline and start-up, on a real database."""
import asyncio
import json
import time
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient

from app import main
from app.connection_manager import ConnectionManager
from app.db import nodes_repo
from app.nodes import node_registry
from tests.support.layouts import site


@pytest.fixture
def client(db, monkeypatch):
    async def place_the_site():
        assert await nodes_repo.save_layout(site())

    db(place_the_site)
    monkeypatch.setattr(main.mqtt_mgr, "is_enabled", False)
    monkeypatch.setattr(main, "_recent_messages", {})
    for name in ("kalman_bank", "anomaly_bank", "isolation_forest_bank", "fusion_engine"):
        monkeypatch.setattr(main, name, type(getattr(main, name))())
    main.floodcast_service.reset_history()
    with TestClient(main.app) as running:
        yield running


def send(client, **values):
    packet = {"seq": 1, "timestamp": time.time(), "source": "SERIAL:COM3", "pole_id": 1, **values}
    client.portal.call(main.ingest_packet, packet)


def stored(client, wanted=1):
    for _ in range(100):
        rows = client.get("/api/telemetry/recent").json()["data"]
        if len(rows) >= wanted:
            return rows
        time.sleep(0.05)
    raise AssertionError(f"only {len(rows)} rows stored")


def test_a_packet_is_analysed_stored_and_sent_to_dashboards(client):
    with client.websocket_connect("/ws") as socket:
        assert socket.receive_json()["type"] == "CONNECTION_ESTABLISHED"
        socket.send_text("ping")
        send(client, water_depth=4.0, voltage=0.0, is_upright=True)
        message = socket.receive_json()
    assert message["type"] == "telemetry" and message["node"]["id"] == 2
    assert message["sensors"]["water_depth"]["value"] == 4.0 and message["forecast"]
    assert stored(client)[0]["stored_at"]


def test_duplicates_and_other_streams_are_ignored(client):
    at = time.time()
    send(client, timestamp=at, water_depth=4.0, mesh_node_id=5, network=1)
    # The same message heard by a second gateway
    send(client, timestamp=at, water_depth=4.0, mesh_node_id=5, network=2)
    send(client, source="MQTT:other", water_depth=9.0)
    send(client, pole_id=None, water_depth=9.0)
    send(client, seq=2, water_depth=4.5, mesh_node_id=5, network=1)
    assert len(stored(client, 2)) == 2


def test_an_unknown_board_appears_in_the_layout(client):
    send(client, pole_id=None, mesh_node_id=999)
    names = [n["name"] for n in client.get("/api/nodes").json()["nodes"]]
    assert "Unplaced device 4" in names


def test_hazards_raise_one_alert_that_can_be_worked_to_resolution(client):
    send(client, voltage=230.0, water_depth=20.0)
    send(client, seq=2, voltage=231.0, water_depth=20.0)
    alerts = client.get("/api/alerts", params={"status": "OPEN"}).json()["alerts"]
    assert sorted(a["alert_type"] for a in alerts) == ["flood_level", "voltage_surge"]
    first, second = alerts[0]["id"], alerts[1]["id"]

    assert client.post(f"/api/alerts/{first}/assign", json={"assigned_to": " "}).status_code == 400
    assert client.post("/api/alerts/999/assign", json={"assigned_to": "a"}).status_code == 404
    assert client.post(f"/api/alerts/{first}/assign", json={"assigned_to": "Crew"}).status_code == 200
    assert client.patch(f"/api/alerts/{first}/status", json={"status": "IN_PROGRESS"}).status_code == 200
    assert client.patch(f"/api/alerts/{first}/status", json={"status": "NO"}).status_code == 400
    assert client.patch("/api/alerts/999/status", json={"status": "RESOLVED"}).status_code == 404
    assert client.patch(f"/api/alerts/{first}/status", json={"status": "RESOLVED"}).status_code == 200
    assert client.post("/api/alerts/999/resolve", json={}).status_code == 404
    assert client.post(f"/api/alerts/{second}/resolve", json={}).status_code == 200
    assert client.post("/api/alerts/resolve-multiple", json={"alert_ids": [first]}).json()["count"] == 0
    send(client, seq=3, voltage=230.0, water_depth=1.0)
    assert client.post("/api/alerts/resolve-multiple",
                       json={"alert_ids": [first + 2]}).json()["status"] == "success"
    assert client.post("/api/alerts/resolve-all", json={}).json()["status"] == "success"
    assert client.post("/api/alerts/reset").status_code == 200
    assert client.get("/api/alerts").json()["alerts"] == []


def test_history_series_stats_export_and_reset(client):
    send(client, voltage=0.0, water_depth=4.0, is_upright=False)
    send(client, seq=2, pole_id=2, water_depth=6.0)
    stored(client, 2)
    history = client.get("/api/telemetry/history", params={"is_upright": "false"}).json()
    assert history["total"] == 1 and history["data"][0]["sensors"]["tilted"]["value"] is True
    series = client.get("/api/telemetry/series", params={"since_timestamp": time.time() - 60}).json()
    assert series["data"] and series["bucket_seconds"] >= 1
    assert client.get("/api/telemetry/stats").json()["sample_count"] == 2
    csv = client.get("/api/telemetry/export").text.splitlines()
    assert csv[0].startswith("recorded_at,node_id") and len(csv) == 3
    assert client.post("/api/telemetry/reset").status_code == 200
    assert client.get("/api/telemetry/recent").json()["data"] == []


def test_the_layout_is_edited_through_the_api_and_survives_a_restart(client):
    assert len(client.post("/api/nodes/add", json={"count": 5}).json()["nodes"]) == 8
    created = client.post("/api/nodes", json={"name": "Spare"}).json()["nodes"][-1]
    uid = created["uid"]
    moved = client.patch(f"/api/nodes/{uid}", json={"number": 50, "lat": 18.5, "lng": 73.8, "name": None}).json()
    assert [n["placed"] for n in moved["nodes"] if n["uid"] == uid] == [True]
    cleared = client.patch(f"/api/nodes/{uid}", json={"lat": None, "lng": None}).json()
    assert [n["placed"] for n in cleared["nodes"] if n["uid"] == uid] == [False]
    assert client.patch(f"/api/nodes/{uid}", json={"number": 1}).status_code == 400
    send(client, pole_id=None, mesh_node_id=4242)
    detected = next(n for n in client.get("/api/nodes").json()["nodes"] if n["hardware_id"] == "4242")
    assigned = client.post(f"/api/nodes/{uid}/assign-device", json={"detected_uid": detected["uid"]}).json()
    assert next(n for n in assigned["nodes"] if n["uid"] == uid)["hardware_id"] == "4242"
    assert client.delete(f"/api/nodes/{uid}").status_code == 200
    assert client.delete(f"/api/nodes/{uid}").status_code == 400
    networks = client.patch("/api/networks/2", json={"name": "East"}).json()["networks"]
    assert networks[1]["name"] == "East"
    exported = client.get("/api/nodes").json()
    assert client.put("/api/nodes/layout", json=exported).status_code == 200
    assert client.put("/api/nodes/layout", json={"nodes": []}).status_code == 400

    node_registry.load([], [])
    with TestClient(main.app) as restarted:
        assert len(restarted.get("/api/nodes").json()["nodes"]) == 8


def test_forecast_routes(client):
    assert "model_loaded" in client.get("/api/forecast/status").json()
    saved = client.post("/api/forecast/thresholds", json={"pole_id": 1, "warning_threshold_cm": 12}).json()
    assert saved["pole_thresholds_cm"]["1"] == 12
    assert client.get("/api/forecast/thresholds").json()["pole_thresholds_cm"]["1"] == 12
    client.post("/api/forecast/thresholds", json={"pole_id": None, "warning_threshold_cm": 20})
    assert client.get("/api/forecast/thresholds").json()["default_threshold_cm"] == 20
    client.post("/api/forecast/thresholds", json={"pole_id": None, "warning_threshold_cm": None})
    assert client.post("/api/forecast/thresholds",
                       json={"pole_id": 1, "warning_threshold_cm": -1}).status_code == 400
    assert client.get("/api/forecast/1").json()["pole_id"] == 1
    assert client.get("/api/forecast/1/history").json()["persisted_forecasts"] == []
    assert client.get("/api/forecast/0").status_code == 400
    assert client.get("/api/forecast/0/history").status_code == 400


def test_forecast_evaluation_reports_the_audit_or_says_it_is_missing(client, monkeypatch, tmp_path):
    from app.routers import forecast

    report = tmp_path / "audit.json"
    monkeypatch.setattr(forecast, "AUDIT_REPORT_PATH", report)
    assert client.get("/api/forecast/evaluation").status_code == 404
    events = {"crossings_scored": 10, "warned_in_advance": 4, "warning_episodes": 8,
              "false_warning_episodes": 2, "false_warning_ratio": 0.25, "detection_rate": 0.4,
              "lead_time_minutes": {"median": 7}}
    report.write_text(json.dumps({"events": {"chrono_test": {"10cm": {
        "v2_rolling": events, "v1_as_deployed": {"detection_rate": 0.3}}}}}), encoding="utf-8")
    body = client.get("/api/forecast/evaluation").json()
    assert body["detection_rate_change_points"] == 10.0 and body["median_lead_time_minutes"] == 7
    assert client.get("/api/forecast/evaluation", params={"threshold_cm": 99}).status_code == 404


def test_device_and_source_settings(client, monkeypatch):
    assert client.get("/api/ports").json()["ports"] == []
    assert client.post("/api/ports/config", json={"port": None}).status_code == 200
    assert client.get("/api/mqtt").json()["connected"] is False
    reconnect = []
    monkeypatch.setattr(main.mqtt_mgr, "trigger_reconnect", lambda: reconnect.append(True))
    for attribute in ("host", "port", "topic", "username", "password"):
        monkeypatch.setattr(main.mqtt_mgr, attribute, getattr(main.mqtt_mgr, attribute))
    assert client.post("/api/mqtt/config", json={"host": "broker"}).status_code == 200
    assert reconnect and client.get("/api/mqtt").json()["host"] == "broker"
    assert client.get("/api/health").json()["status"] == "ok"
    assert main.system_health()["database_connected"] is True


def test_database_settings(client, monkeypatch):
    from app.routers import telemetry

    assert client.get("/api/telemetry/db-config").json()["connected"] is True
    body = {"host": "h", "port": 1, "user": "u", "password": "p", "database": "d"}
    monkeypatch.setattr(telemetry, "reconnect_db", AsyncMock(side_effect=OSError("refused")))
    assert client.post("/api/telemetry/db-config", json=body).status_code == 400
    monkeypatch.setattr(telemetry, "reconnect_db", AsyncMock(return_value={"status": "success"}))
    assert client.post("/api/telemetry/db-config", json=body).json() == {"status": "success"}
    assert client.post("/api/telemetry/db-config", json={**body, "password": ""}).status_code == 200
    assert telemetry.reconnect_db.await_args.kwargs["password"] == telemetry.settings.DB_PASSWORD


def test_switching_stream_resets_the_filters_and_refills_the_forecaster(client):
    send(client, water_depth=4.0)
    stored(client)
    before = main.kalman_bank
    assert client.post("/api/stream", json={"stream": "mqtt"}).status_code == 200
    assert main.kalman_bank is not before
    assert client.post("/api/stream", json={"stream": "serial"}).status_code == 200


def test_pipeline_faults_do_not_stop_ingestion(client, monkeypatch, caplog):
    monkeypatch.setattr(main.floodcast_service, "process_packet", Mock(side_effect=RuntimeError("model")))
    send(client, water_depth=4.0)
    assert stored(client)
    monkeypatch.setattr(main.node_registry, "resolve", lambda _p: 1 / 0)
    send(client, seq=2, water_depth=4.0)
    assert "Error processing telemetry packet" in caplog.text


def test_sockets_that_fail_are_dropped():
    class Socket:
        def __init__(self, broken):
            self.broken, self.sent = broken, []

        async def accept(self):
            pass

        async def send_json(self, message):
            if self.broken:
                raise RuntimeError("gone")
            self.sent.append(message)

    async def body():
        manager = ConnectionManager()
        await manager.broadcast({})
        good, bad = Socket(False), Socket(True)
        await manager.connect(good)
        await manager.connect(bad)
        await manager.broadcast({"n": 1})
        assert manager.active_connections == [good] and good.sent == [{"n": 1}]
        await manager.disconnect(good)
        await manager.disconnect(good)
        assert manager.active_connections == []

    asyncio.run(body())


def test_shutdown_writes_what_is_still_buffered(db):
    # Regression: shutdown cancelled the flush worker without waiting, so its last
    # flush raced close_db() over one connection; on Windows the loop never closed.
    async def place_the_site():
        assert await nodes_repo.save_layout(site())

    db(place_the_site)
    with TestClient(main.app) as first:
        send(first, water_depth=7.5)
    assert main.flush_task.done()
    with TestClient(main.app) as second:
        rows = stored(second)
        assert len(rows) == 1
        assert rows[0]["sensors"]["water_depth"]["value"] is not None


def test_history_search_sort_window_and_csv_export(client):
    base = time.time() - 600
    for seq in range(1, 6):
        send(client, seq=seq, timestamp=base + seq * 60, voltage=float(seq), pole_id=1 + seq % 2)
    stored(client, 5)
    start = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(base + 90))
    end = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(base + 270))
    page = client.get("/api/telemetry/history", params={
        "start": start, "end": end, "sort_by": "sequence", "sort_dir": "asc", "limit": 2}).json()
    assert page["total"] == 3 and [r["sequence"] for r in page["data"]] == [2, 3]
    by_voltage = client.get("/api/telemetry/history", params={"sort_by": "voltage"}).json()["data"]
    voltages = [r["sensors"]["voltage"]["value"] for r in by_voltage]
    assert voltages == sorted(voltages, reverse=True)
    named = client.get("/api/telemetry/history", params={"q": "node 3"}).json()
    assert named["total"] == 3  # odd sequences went to uid 2, named "Node 3"
    assert client.get("/api/telemetry/history", params={"sort_by": "nope"}).status_code == 400
    assert client.get("/api/telemetry/history", params={"sort_dir": "up"}).status_code == 422
    assert client.get("/api/telemetry/history", params={"limit": 100000}).status_code == 422
    assert client.get("/api/telemetry/recent", params={"limit": 0}).status_code == 422

    response = client.get("/api/telemetry/export", params={"start": start, "end": end, "sort_dir": "asc"})
    assert response.headers["content-type"].startswith("text/csv")
    lines = response.text.splitlines()
    assert lines[0].startswith("recorded_at,node_id") and len(lines) == 4
    assert [line.split(",")[3] for line in lines[1:]] == ["2", "3", "4"]
    assert client.get("/api/telemetry/export", params={"sort_by": "nope"}).status_code == 400


def test_csv_export_has_no_row_cap(db):
    async def many():
        from app.db import connection
        now = time.time()
        rows = [(i, now - i, 1, "SERIAL:COM3") for i in range(2600)]
        async with connection.get_pool().acquire() as conn:
            await conn.executemany(
                "INSERT INTO telemetry (seq, timestamp, pole_id, source) VALUES ($1, $2, $3, $4)", rows)

    db(many)
    with TestClient(main.app) as running:
        lines = running.get("/api/telemetry/export").text.splitlines()
    assert len(lines) == 2601


def test_alert_lists_and_counts_follow_the_window_and_node(client):
    send(client, voltage=230.0)
    send(client, seq=2, pole_id=2, voltage=230.0)
    later = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600))
    summary = client.get("/api/alerts/summary").json()
    assert summary["total"] == 2 and summary["by_severity"] == {"critical": 2}
    assert client.get("/api/alerts/summary", params={"node": 2}).json()["total"] == 1
    assert client.get("/api/alerts/summary", params={"start": later}).json()["total"] == 0
    assert len(client.get("/api/alerts", params={"node": 1}).json()["alerts"]) == 1
    assert client.get("/api/alerts", params={"end": "2000-01-01T00:00:00Z"}).json()["alerts"] == []
    assert client.get("/api/alerts", params={"limit": 5000}).status_code == 422
    assert client.get("/api/forecast/1/history", params={"limit": 501}).status_code == 422


def test_serial_baud_rate_is_applied(client, monkeypatch):
    monkeypatch.setattr(main.serial_mgr, "baudrate", main.serial_mgr.baudrate)
    applied = client.post("/api/ports/config", json={"port": None, "baud_rate": 57600}).json()
    assert applied["baud_rate"] == 57600 and main.serial_mgr.baudrate == 57600
    assert client.post("/api/ports/config", json={"port": None, "baudrate": 9600}).json()["baud_rate"] == 9600
    assert client.get("/api/ports").json()["baud_rate"] == 9600
    assert client.post("/api/ports/config", json={"port": None, "baud_rate": 12345}).status_code == 400


def test_mqtt_settings_survive_a_restart(client, monkeypatch, isolated_runtime_settings):
    for attribute in ("host", "port", "topic", "username", "password", "is_enabled"):
        monkeypatch.setattr(main.mqtt_mgr, attribute, getattr(main.mqtt_mgr, attribute))
    monkeypatch.setattr(main.mqtt_mgr, "trigger_reconnect", lambda: None)
    monkeypatch.setattr(main.mqtt_mgr, "run_loop", AsyncMock())

    saved = client.post("/api/mqtt/config", json={"host": "broker.lan", "port": 8883, "username": "pole",
                                                  "password": "s3cret"}).json()
    assert saved["persisted"] is True
    # Saving again without a password keeps the stored one
    client.post("/api/mqtt/config", json={"host": "broker.lan", "port": 8883, "username": "pole"})
    assert client.post("/api/mqtt/config", json={"host": " ", "topic": "x"}).status_code == 400

    main.mqtt_mgr.host, main.mqtt_mgr.password, main.mqtt_mgr.is_enabled = "localhost", None, False
    with TestClient(main.app):
        assert (main.mqtt_mgr.host, main.mqtt_mgr.port, main.mqtt_mgr.password) == ("broker.lan", 8883, "s3cret")
        assert main.mqtt_mgr.topic == "niriksha/poles/+/telemetry" and main.mqtt_mgr.is_enabled is True


def test_forecast_status_lists_every_node_in_the_layout(client):
    statuses = client.get("/api/forecast/status").json()["pole_statuses"]
    assert set(statuses) == {str(node.uid) for node in node_registry.nodes()}
