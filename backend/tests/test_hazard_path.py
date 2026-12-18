"""From packet to alert: raw readings decide, and no database never means no alert."""
import asyncio
import time
from unittest.mock import AsyncMock, Mock, patch

import pytest

from app import main
from app.db import connection


@pytest.fixture
def pipeline(monkeypatch):
    """The real pipeline with no database; every outward effect is recorded."""
    assert connection.get_pool() is None
    for name in ("kalman_bank", "anomaly_bank", "isolation_forest_bank", "fusion_engine", "unsaved_alerts"):
        monkeypatch.setattr(main, name, type(getattr(main, name))())
    monkeypatch.setattr(main, "_recent_messages", {})
    main.floodcast_service.reset_history()
    with (
        patch("app.main.buffer_insert_telemetry", new=AsyncMock()),
        patch("app.main.buffer_forecast", new=Mock()),
        patch("app.main.ws_manager.broadcast", new=AsyncMock()) as broadcast,
        patch("app.main.mqtt_mgr.publish_alert", new=AsyncMock()) as publish,
        patch("app.main.enqueue_critical_alert", new=AsyncMock()) as calls,
    ):
        yield {"broadcast": broadcast, "publish": publish, "calls": calls}


def feed(*packets):
    async def body():
        for seq, values in enumerate(packets, start=1):
            await main.ingest_packet({"seq": seq, "timestamp": time.time(), "source": "SERIAL:COM3",
                                      "pole_id": 1, "is_upright": True, **values})
    asyncio.run(body())


def sent(recorder, kind):
    return [c.args[0] for c in recorder.await_args_list if c.args[0].get("type") == kind]


def test_without_a_database_a_hazard_is_still_broadcast_once(pipeline):
    feed({"voltage": 230.0}, {"voltage": 231.0}, {"voltage": 229.0})

    alerts = sent(pipeline["broadcast"], "NEW_ALERT")
    assert len(alerts) == 1
    alert = alerts[0]["alert"]
    assert alert["alert_type"] == "voltage_surge" and alert["severity"] == "critical"
    assert alert["id"] is None and alert["persisted"] is False and alert["source"] == "serial"
    pipeline["publish"].assert_awaited_once()
    # Phone calls are keyed by a stored alert id
    pipeline["calls"].assert_not_awaited()


def test_a_cleared_hazard_is_announced_again_when_it_returns(pipeline):
    feed({"voltage": 230.0}, {"voltage": 0.0}, {"voltage": 230.0})
    assert len(sent(pipeline["broadcast"], "NEW_ALERT")) == 2


def test_a_slow_database_does_not_hold_back_the_alert(pipeline, monkeypatch):
    async def stuck(**_):
        await asyncio.sleep(5)

    monkeypatch.setattr(main, "ALERT_STORE_TIMEOUT_SEC", 0.05)
    monkeypatch.setattr(main, "store_alert", stuck)
    started = time.monotonic()
    feed({"voltage": 230.0})
    assert time.monotonic() - started < 2
    assert sent(pipeline["broadcast"], "NEW_ALERT")[0]["alert"]["persisted"] is False


def test_a_stored_alert_carries_its_id_and_is_not_repeated_during_an_outage(pipeline, monkeypatch):
    stored = {"id": 7, "pole_id": 1, "alert_type": "voltage_surge", "severity": "critical"}
    monkeypatch.setattr(main, "store_alert", AsyncMock(return_value=("new", stored)))
    feed({"voltage": 230.0})
    monkeypatch.setattr(main, "store_alert", AsyncMock(return_value=("unavailable", None)))
    feed({"voltage": 230.0})

    alerts = sent(pipeline["broadcast"], "NEW_ALERT")
    assert [a["alert"]["id"] for a in alerts] == [7]
    assert alerts[0]["alert"]["persisted"] is True
    pipeline["calls"].assert_awaited_once()


def test_a_voltage_step_alerts_on_the_first_packet_not_after_the_filter_catches_up(pipeline):
    feed(*([{"voltage": 0.0}] * 30), {"voltage": 6.0})

    alerts = sent(pipeline["broadcast"], "NEW_ALERT")
    assert len(alerts) == 1 and alerts[0]["alert"]["trigger_value"] == 6.0
    last = sent(pipeline["broadcast"], "telemetry")[-1]
    # The dashboard still shows the smoothed value, but the packet is marked critical
    assert last["sensors"]["voltage"]["value"] < 6.0
    assert last["status"] == "CRITICAL"


def test_switching_stream_forgets_unsaved_alerts(pipeline):
    feed({"voltage": 230.0})
    assert main.unsaved_alerts.is_latched(1, "voltage_surge", "serial")
    asyncio.run(main.on_stream_change("serial"))
    assert not main.unsaved_alerts.is_latched(1, "voltage_surge", "serial")
