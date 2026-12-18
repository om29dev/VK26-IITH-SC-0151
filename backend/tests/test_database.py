"""Repositories, schema and buffer against a real PostgreSQL."""
import asyncio
import time

import asyncpg
import pytest

from app import db as repo
from app.core.config import settings
from app.db import buffer, connection, nodes_repo, schema
from app.nodes import NodeRegistry


def reading(node=1, at=None, **values):
    return {"seq": 1, "timestamp": at or time.time(), "pole_id": node, "source": "SERIAL:COM3", **values}


async def store(*packets):
    for packet in packets:
        await repo.buffer_insert_telemetry(packet)
    await repo.flush_buffer_now()


def test_migration_renames_the_old_current_column_and_keeps_its_values(db):
    async def body():
        async with connection.get_pool().acquire() as conn:
            await conn.execute("ALTER TABLE telemetry RENAME COLUMN current_a TO current_ma")
            await conn.execute("INSERT INTO telemetry (seq, current_ma) VALUES (1, 0.42)")
            await schema.create_tables_and_indexes(conn)
            return await conn.fetchval("SELECT current_a FROM telemetry")

    assert db(body) == 0.42


def test_telemetry_is_read_back_filtered_and_in_order(db):
    async def body():
        now = time.time()
        await store(
            reading(1, now - 20, water_depth=4.0, voltage=0.0, is_upright=True),
            reading(1, now - 10, water_depth=6.0, voltage=2.0, is_upright=False, is_ml_anomaly=True),
            reading(2, now - 5, water_depth=9.0),
            reading(1, now, water_depth=50.0, source="MQTT:poles"),
        )
        recent = await repo.get_recent_telemetry(pole_id=1, stream="serial", since_timestamp=now - 60)
        history = await repo.get_telemetry_history(
            limit=1, pole_id=1, is_upright=False, since_timestamp=now - 60, until_timestamp=now, stream="serial"
        )
        stats = await repo.get_telemetry_stats(
            since_timestamp=now - 60, until_timestamp=now - 1, pole_id=1, stream="serial"
        )
        series = await repo.get_telemetry_series(now - 60, 3600, pole_id=1, stream="serial")
        return recent, history, stats, series

    recent, history, stats, series = db(body)
    assert [r["water_depth"] for r in recent] == [4.0, 6.0]
    assert history["total"] == 1 and history["data"][0]["water_depth"] == 6.0
    node = stats["poles"][1]
    assert node["water_depth"] == {"min": 4.0, "max": 6.0, "avg": 5.0}
    assert node["tilt_incidents"] == 1 and node["ml_anomalies"] == 1
    assert node["battery_pct"]["avg"] is None
    assert sum(r["water_depth"] for r in series) / len(series) == pytest.approx(5.0, abs=1.1)


def test_clearing_telemetry_drops_stored_and_buffered_rows(db):
    async def body():
        await store(reading())
        await repo.buffer_insert_telemetry(reading())
        await repo.clear_telemetry()
        await repo.flush_buffer_now()
        return await repo.get_recent_telemetry()

    assert db(body) == []


def test_buffer_flushes_when_full_and_on_the_worker_tick(db, monkeypatch):
    monkeypatch.setattr(settings, "BATCH_MAX_SIZE", 2)
    monkeypatch.setattr(settings, "BATCH_INTERVAL_SEC", 0.01)

    async def body():
        await repo.buffer_insert_telemetry(reading())
        await repo.buffer_insert_telemetry(reading())
        full = len(await repo.get_recent_telemetry())

        worker = asyncio.create_task(repo.batch_flush_worker())
        await repo.buffer_insert_telemetry(reading())
        await asyncio.sleep(0.1)
        ticked = len(await repo.get_recent_telemetry())

        buffer._batch_buffer.append(reading())
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        assert worker.cancelled()
        # Shutdown flushes what is left once the worker has ended
        await repo.flush_buffer_now()
        return full, ticked, len(await repo.get_recent_telemetry())

    assert db(body) == (2, 3, 4)


def test_a_bad_batch_is_logged_and_does_not_stop_ingestion(db, caplog):
    async def body():
        await store(reading(water_depth="deep"))
        await store(reading(water_depth=1.0))
        return await repo.get_recent_telemetry()

    assert [r["water_depth"] for r in db(body)] == [1.0]
    assert "rows PostgreSQL rejected" in caplog.text


async def raise_alert(node=1, kind="voltage_surge", severity="critical", source="serial"):
    return await repo.record_alert_if_new(node, kind, severity, "Voltage", "Above 5 V", 9.0, "V", source)


def test_alert_workflow_from_raise_to_resolve(db):
    async def body():
        first = await raise_alert()
        assert await raise_alert() is None, "one open alert per node and type"
        assigned = await repo.assign_alert(first["id"], "Field Crew A", "on the way")
        progressing = await repo.update_alert_status(first["id"], "in_progress")
        resolved = await repo.resolve_alert(first["id"], "Asha")
        again = await raise_alert()
        return assigned, progressing, resolved, again

    assigned, progressing, resolved, again = db(body)
    assert assigned["status"] == "ASSIGNED" and assigned["assigned_to"] == "Field Crew A"
    assert progressing["status"] == "IN_PROGRESS" and progressing["notes"] == "on the way"
    assert resolved["status"] == "RESOLVED" and resolved["resolved_by"] == "Asha"
    assert again is not None, "a resolved hazard can be raised again"


def test_alerts_are_filtered_and_bulk_resolved_per_stream(db):
    async def body():
        a = await raise_alert(1)
        b = await raise_alert(2, "flood_level", "warning")
        c = await raise_alert(1, source="mqtt")
        seen = {
            "open": [x["id"] for x in await repo.get_alerts(status="OPEN", stream="serial")],
            "warning": [x["id"] for x in await repo.get_alerts(severity="warning")],
            "node": [x["id"] for x in await repo.get_alerts(status="UNRESOLVED", pole_id=2, severity="all")],
            "mqtt": [x["id"] for x in await repo.get_alerts(status="ALL", stream="mqtt")],
        }
        multiple = await repo.resolve_multiple_alerts([a["id"]])
        assert await repo.resolve_multiple_alerts([]) == []
        swept = await repo.resolve_all_alerts(pole_id=2, stream="serial")
        left = [x["id"] for x in await repo.get_alerts(status="OPEN")]
        await repo.clear_all_alerts()
        return a, b, c, seen, multiple, swept, left, await repo.get_alerts()

    a, b, c, seen, multiple, swept, left, cleared = db(body)
    assert sorted(seen["open"]) == [a["id"], b["id"]]
    assert seen["warning"] == [b["id"]] and seen["node"] == [b["id"]]
    assert seen["mqtt"] == [c["id"]]
    assert [m["id"] for m in multiple] == [a["id"]]
    assert swept == 1 and left == [c["id"]] and cleared == []


def test_unknown_alerts_and_statuses(db):
    async def body():
        assert await repo.assign_alert(999, "nobody") is None
        assert await repo.resolve_alert(999) is None
        with pytest.raises(ValueError):
            await repo.update_alert_status(1, "IGNORED")

    db(body)


def test_forecasts_are_stored_and_listed(db):
    async def body():
        for node in (1, 2):
            await repo.record_forecast({
                "pole_id": node, "forecast_status": "MODEL_READY", "current_depth_cm": 4.0,
                "forecast": {"5_minutes": 5.0, "10_minutes": 6.0, "15_minutes": 7.0},
            })
        return await repo.get_recent_forecasts(pole_id=2), await repo.get_recent_forecasts()

    one, both = db(body)
    assert [r["pred_15m_cm"] for r in one] == [7.0]
    assert len(both) == 2 and isinstance(both[0]["generated_at"], str)


def test_layout_round_trips_through_the_database(db):
    async def body():
        registry = NodeRegistry()
        assert await nodes_repo.load_layout(registry)
        registry.add_devices(4)
        registry.add_devices(4)
        registry.update_network(2, name="East", serial_port="COM9")
        assert await nodes_repo.save_layout(registry) and not registry.dirty

        loaded = NodeRegistry()
        await nodes_repo.load_layout(loaded)
        return registry.as_dict(), loaded.as_dict()

    saved, loaded = db(body)
    assert loaded == saved


def test_everything_degrades_quietly_without_a_database(monkeypatch):
    monkeypatch.setattr(connection, "_pool", None)

    async def body():
        registry = NodeRegistry()
        assert await repo.get_recent_telemetry() == []
        assert (await repo.get_telemetry_history())["total"] == 0
        assert (await repo.get_telemetry_stats())["sample_count"] == 0
        assert await repo.get_telemetry_series(0, 60) == []
        assert await repo.get_alerts() == []
        assert await raise_alert() is None
        assert await repo.assign_alert(1, "a") is None
        assert await repo.update_alert_status(1, "RESOLVED") is None
        assert await repo.resolve_multiple_alerts([1]) == []
        assert await repo.resolve_all_alerts() == 0
        assert await repo.get_recent_forecasts() == []
        await repo.clear_all_alerts()
        await repo.clear_telemetry()
        await repo.record_forecast({})
        await repo.ensure_forecasts_table()
        assert not await nodes_repo.load_layout(registry)
        assert not await nodes_repo.save_layout(registry)
        assert repo.get_db_config()["connected"] is False

    asyncio.run(body())


class BrokenPool:
    _closed = False

    def acquire(self):
        raise asyncpg.PostgresConnectionError("server went away")


def test_a_database_failing_mid_run_is_logged_not_raised(monkeypatch):
    monkeypatch.setattr(connection, "_pool", BrokenPool())

    async def body():
        registry = NodeRegistry()
        assert await repo.get_recent_telemetry() == []
        assert (await repo.get_telemetry_history())["data"] == []
        assert (await repo.get_telemetry_stats())["poles"] == {}
        assert await repo.get_telemetry_series(0, 60) == []
        assert await repo.get_alerts() == []
        assert await raise_alert() is None
        assert await repo.assign_alert(1, "a") is None
        assert await repo.update_alert_status(1, "RESOLVED") is None
        assert await repo.resolve_multiple_alerts([1]) == []
        assert await repo.resolve_all_alerts() == 0
        assert await repo.get_recent_forecasts() == []
        await repo.clear_all_alerts()
        await repo.clear_telemetry()
        await repo.record_forecast({})
        await repo.ensure_forecasts_table()
        assert not await nodes_repo.load_layout(registry)
        assert not await nodes_repo.save_layout(registry)

    asyncio.run(body())


def test_unreachable_server_leaves_the_backend_running(monkeypatch):
    monkeypatch.setattr(settings, "DB_PORT", 1)

    async def body():
        return await connection.init_db()

    assert asyncio.run(body()) is None


def test_reconnecting_switches_pool_and_writes_the_env_file(db, tmp_path, monkeypatch):
    env = tmp_path / "backend" / ".env"
    env.parent.mkdir()
    env.write_text("DB_HOST=old\nKEEP=1\n", encoding="utf-8")
    monkeypatch.setattr(connection, "ENV_PATH", env)

    async def body():
        return await repo.reconnect_db(
            settings.DB_HOST, settings.DB_PORT, settings.DB_USER, settings.DB_PASSWORD, settings.DB_NAME
        )

    assert db(body)["status"] == "success"
    written = env.read_text(encoding="utf-8")
    assert f"DB_NAME='{settings.DB_NAME}'" in written and "KEEP=1" in written and "DB_HOST=old" not in written


def test_a_new_site_is_empty_and_old_history_brings_back_its_boards(db):
    async def body():
        fresh = NodeRegistry()
        assert await nodes_repo.load_layout(fresh)
        empty = fresh.nodes()
        await repo.clear_all_alerts()
        await raise_alert(1)
        async with connection.get_pool().acquire() as conn:
            await conn.execute("DELETE FROM nodes")
        upgraded = NodeRegistry()
        assert await nodes_repo.load_layout(upgraded)
        return empty, upgraded.nodes()

    empty, upgraded = db(body)
    assert empty == []
    assert [(n.uid, n.number, n.role, n.lat) for n in upgraded] == [
        (3, 1, "gateway", None), (1, 2, "relay", None), (2, 3, "relay", None)
    ]
