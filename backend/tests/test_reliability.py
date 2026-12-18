"""The database layer through outages, retries, retention and growth."""
import asyncio
import datetime
import time

import asyncpg
import pytest
from dotenv import dotenv_values

from app import db as repo
from app.core.config import settings
from app.db import buffer, connection, retention


def reading(node=1, at=None, **values):
    return {"seq": 1, "timestamp": at or time.time(), "pole_id": node, "source": "SERIAL:COM3", **values}


def forecast(node=1, depth=4.0):
    return {"pole_id": node, "model_version": "test", "forecast_status": "MODEL_READY",
            "current_depth_cm": depth, "forecast": {"5_minutes": depth + 1}}


def test_the_buffer_keeps_only_the_newest_rows_while_the_database_is_down(monkeypatch):
    monkeypatch.setattr(settings, "BATCH_BUFFER_CAP", 5)
    monkeypatch.setattr(settings, "BATCH_MAX_SIZE", 1)
    buffer.clear_buffer()

    async def body():
        for seq in range(12):
            await repo.buffer_insert_telemetry(reading(seq=seq))

    asyncio.run(body())
    assert [p["seq"] for p in buffer._batch_buffer] == [7, 8, 9, 10, 11]
    assert buffer.dropped_count() == 7
    buffer.clear_buffer()


def test_a_batch_lost_with_the_connection_is_retried(db, monkeypatch):
    class DroppingPool:
        """Loses the connection on the first write only."""

        def __init__(self, pool):
            self.pool, self.calls = pool, 0

        def acquire(self):
            self.calls += 1
            if self.calls == 1:
                raise ConnectionResetError("network gone")
            return self.pool.acquire()

    async def body():
        real = connection.get_pool
        flaky = DroppingPool(real())
        monkeypatch.setattr(connection, "get_pool", lambda: flaky)
        await repo.buffer_insert_telemetry(reading(water_depth=3.0))
        await repo.flush_buffer_now()
        kept = buffer.pending_count()
        await repo.flush_buffer_now()
        monkeypatch.setattr(connection, "get_pool", real)
        return kept, await repo.get_recent_telemetry()

    kept, rows = db(body)
    assert kept == 1 and [r["water_depth"] for r in rows] == [3.0]


def test_rows_no_longer_carry_a_copy_of_the_packet(db):
    async def body():
        await repo.buffer_insert_telemetry(reading(water_depth=2.0))
        await repo.flush_buffer_now()
        async with connection.get_pool().acquire() as conn:
            return await conn.fetchval("SELECT raw_payload FROM telemetry")

    assert db(body) is None


def test_one_forecast_is_stored_per_node_and_time_bucket(db, monkeypatch):
    monkeypatch.setattr(settings, "FORECAST_PERSIST_INTERVAL_SEC", 60)

    async def body():
        queued = [
            repo.buffer_forecast(forecast(1), timestamp=600.0),
            repo.buffer_forecast(forecast(1), timestamp=630.0),  # same minute
            repo.buffer_forecast(forecast(2), timestamp=630.0),  # other node
            repo.buffer_forecast(forecast(1), timestamp=660.0),  # next minute
        ]
        await repo.flush_buffer_now()
        return queued, await repo.get_recent_forecasts(limit=10)

    queued, rows = db(body)
    assert queued == [True, False, True, True]
    assert sorted(r["pole_id"] for r in rows) == [1, 1, 2]


def test_old_telemetry_and_forecasts_are_pruned(db, monkeypatch):
    monkeypatch.setattr(settings, "TELEMETRY_RETENTION_DAYS", 30)
    monkeypatch.setattr(settings, "FORECAST_RETENTION_DAYS", 7)
    monkeypatch.setattr(retention, "_BATCH_ROWS", 2)
    now = time.time()

    async def body():
        await repo.buffer_insert_telemetry(reading(at=now - 40 * 86400))
        for days in (31, 35, 60):
            await repo.buffer_insert_telemetry(reading(at=now - days * 86400))
        await repo.buffer_insert_telemetry(reading(at=now - 86400))
        repo.buffer_forecast(forecast(), timestamp=now)
        await repo.flush_buffer_now()
        async with connection.get_pool().acquire() as conn:
            await conn.execute("UPDATE flood_forecasts SET generated_at = now() - interval '8 days'")
        removed = await repo.prune_old_rows(now)
        return removed, len(await repo.get_recent_telemetry())

    removed, left = db(body)
    assert removed == {"telemetry": 4, "flood_forecasts": 1} and left == 1


def test_a_zero_retention_keeps_everything(db, monkeypatch):
    monkeypatch.setattr(settings, "TELEMETRY_RETENTION_DAYS", 0)
    monkeypatch.setattr(settings, "FORECAST_RETENTION_DAYS", 0)

    async def body():
        await repo.buffer_insert_telemetry(reading(at=1.0))
        await repo.flush_buffer_now()
        return await repo.prune_old_rows()

    assert db(body) == {"telemetry": 0, "flood_forecasts": 0}


def test_retention_without_a_database_does_nothing():
    assert asyncio.run(repo.prune_old_rows()) == {"telemetry": 0, "flood_forecasts": 0}


def test_the_backend_connects_once_postgresql_comes_up(postgres, monkeypatch):
    real_port = settings.DB_PORT
    monkeypatch.setattr(settings, "DB_PORT", 1)
    monkeypatch.setattr(settings, "DB_RETRY_MAX_SEC", 0.01)
    attempts = []
    real_init = connection.init_db

    async def init_db():
        attempts.append(settings.DB_PORT)
        if len(attempts) == 2:
            settings.DB_PORT = real_port  # the server is back
        return await real_init()

    monkeypatch.setattr(connection, "init_db", init_db)
    monkeypatch.setattr(asyncio, "sleep", _no_wait(asyncio.sleep))
    restored = []

    async def body():
        await connection.keep_trying_to_connect(lambda: _record(restored))
        connected = connection.get_pool() is not None
        await connection.close_db()
        return connected

    assert asyncio.run(body()) is True
    assert attempts == [1, 1] and restored == [True]


def _no_wait(real_sleep):
    async def sleep(_delay):
        await real_sleep(0)
    return sleep


async def _record(into):
    into.append(True)


def test_env_values_are_quoted_and_cannot_add_settings(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text("DB_HOST=old\nKEEP=1\n", encoding="utf-8")
    monkeypatch.setattr(connection, "ENV_PATH", env)
    password = "it's \"quoted\" # not a comment \\ end"
    connection._persist_env_credentials("db.local", 5433, "op", password, "site")

    values = dotenv_values(env)
    assert values["DB_PASSWORD"] == password and values["DB_HOST"] == "db.local"
    assert values["DB_PORT"] == "5433" and values["KEEP"] == "1"


@pytest.mark.parametrize("bad", ["pa\nINJECTED=1", "x\r", "${HOME}"])
def test_values_env_cannot_hold_are_refused(bad):
    with pytest.raises(ValueError):
        asyncio.run(connection.reconnect_db("h", 5432, "u", bad, "d"))


def test_history_is_searched_sorted_and_windowed_in_sql(db):
    now = time.time()

    async def body():
        await repo.buffer_insert_telemetry(reading(1, now - 300, seq=1, voltage=3.0))
        await repo.buffer_insert_telemetry(reading(2, now - 200, seq=2, voltage=9.0))
        await repo.buffer_insert_telemetry(reading(3, now - 100, seq=3, voltage=None))
        await repo.buffer_insert_telemetry(reading(1, now - 50, seq=4, voltage=1.0, source="SERIAL:COM9_X"))
        await repo.flush_buffer_now()
        async with connection.get_pool().acquire() as conn:
            await conn.execute("INSERT INTO nodes (uid, number, name) VALUES (2, 20, 'Ridge 50% East')")
        by_name = await repo.get_telemetry_history(q="ridge 50%")
        by_literal_percent = await repo.get_telemetry_history(q="%")
        by_underscore = await repo.get_telemetry_history(q="9_x")
        by_number = await repo.get_telemetry_history(q="20")
        by_voltage = await repo.get_telemetry_history(sort_by="voltage", sort_dir="asc", limit=2, offset=1)
        windowed = await repo.get_telemetry_history(since_timestamp=now - 250, until_timestamp=now - 60)
        exported = [r async for r in repo.iter_telemetry_history(sort_by="timestamp", sort_dir="asc")]
        return by_name, by_literal_percent, by_underscore, by_number, by_voltage, windowed, exported

    by_name, percent, underscore, number, by_voltage, windowed, exported = db(body)
    assert [r["seq"] for r in by_name["data"]] == [2] and by_name["total"] == 1
    assert [r["seq"] for r in percent["data"]] == [2]
    assert [r["seq"] for r in underscore["data"]] == [4]
    assert [r["seq"] for r in number["data"]] == [2]
    # Ascending puts the missing voltage first; the page starts after it
    assert [r["voltage"] for r in by_voltage["data"]] == [1.0, 3.0] and by_voltage["total"] == 4
    assert [r["seq"] for r in windowed["data"]] == [3, 2]
    assert [r["seq"] for r in exported] == [1, 2, 3, 4]


def test_history_refuses_an_unknown_sort():
    with pytest.raises(ValueError):
        asyncio.run(repo.get_telemetry_history(sort_by="raw_payload; DROP TABLE telemetry"))
    with pytest.raises(ValueError):
        asyncio.run(repo.get_telemetry_history(sort_dir="sideways"))


def test_alerts_are_counted_for_a_window_and_a_node(db):
    async def body():
        await repo.record_alert_if_new(1, "voltage_surge", "critical", "V", "d", 9.0, "V", "serial")
        await repo.record_alert_if_new(1, "flood_level", "warning", "W", "d", 20.0, "cm", "serial")
        await repo.record_alert_if_new(2, "flood_level", "warning", "W", "d", 20.0, "cm", "serial")
        await repo.record_alert_if_new(2, "voltage_surge", "critical", "V", "d", 9.0, "V", "mqtt")
        async with connection.get_pool().acquire() as conn:
            await conn.execute("UPDATE alerts SET triggered_at = now() - interval '3 days' WHERE pole_id = 2")
            await conn.execute("UPDATE alerts SET status = 'RESOLVED' WHERE alert_type = 'flood_level' AND pole_id = 1")
        since = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=1)
        return (
            await repo.get_alert_summary(stream="serial"),
            await repo.get_alert_summary(start=since, stream="serial"),
            await repo.get_alert_summary(pole_id=2, end=since, stream="serial"),
            await repo.get_alerts(start=since, stream="serial"),
        )

    everything, recent, old_node2, listed = db(body)
    assert everything["total"] == 3 and everything["by_severity"] == {"critical": 1, "warning": 2}
    assert recent["total"] == 2 and recent["open"] == 1 and recent["by_status"] == {"UNRESOLVED": 1, "RESOLVED": 1}
    assert old_node2["total"] == 1 and old_node2["by_type"] == {"flood_level": 1}
    assert {a["pole_id"] for a in listed} == {1} and everything["database_connected"] is True


def test_alert_summary_without_a_database():
    assert asyncio.run(repo.get_alert_summary())["database_connected"] is False


def test_a_data_error_is_not_mistaken_for_an_outage():
    assert not issubclass(asyncpg.exceptions.DataError, buffer._TRANSIENT_ERRORS)
    assert issubclass(asyncpg.exceptions.ConnectionDoesNotExistError, buffer._TRANSIENT_ERRORS)
