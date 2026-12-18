import asyncio
import os

# Set before the app is imported: tests never touch the operator's database, ports or broker.
os.environ["DB_NAME"] = os.environ.get("TEST_DB_NAME", "niriksha_test")
os.environ["MQTT_ENABLED"] = "false"
os.environ["AUTH_MODE"] = "off"
os.environ["SAVE_AI_MARKDOWN"] = "false"
os.environ["SERIAL_PORT"] = ""
# Set but empty, so a developer's .env can never make a test call the real model
os.environ["BEDROCK_MODEL_ID"] = ""
os.environ["BEDROCK_GUARDRAIL_ID"] = ""
os.environ["STREAM_SOURCE"] = "serial"
os.environ["GEOCODER_URL"] = ""
os.environ["BIGDATACLOUD_API_KEY"] = ""

import asyncpg
import pytest

from app.core.config import settings
from app.db import connection
from app.db.buffer import clear_buffer
from app.nodes import node_registry
from app.protocols.serial_manager import SerialManager
from app.protocols.stream_source import SERIAL, stream_selector
from tests.support.layouts import three_boards

TABLES = "telemetry, alerts, nodes, networks, flood_forecasts, node_addresses"


@pytest.fixture(autouse=True)
def isolated_stream_selection(tmp_path, monkeypatch):
    """Tests start on the serial stream and never touch the operator's saved choice."""
    monkeypatch.setattr(stream_selector, "path", tmp_path / "stream_source.json")
    stream_selector.select(SERIAL)
    yield stream_selector
    stream_selector.reload()


@pytest.fixture(autouse=True)
def isolated_runtime_settings(tmp_path, monkeypatch):
    """MQTT settings saved by a test go to a throwaway file, never the operator's."""
    from app.core.runtime_settings import runtime_settings

    monkeypatch.setattr(runtime_settings, "path", tmp_path / "runtime_settings.json")
    yield runtime_settings


@pytest.fixture(autouse=True)
def fresh_layout():
    """Every test starts from a placed three-board layout with nothing bound."""
    node_registry.load(three_boards(), [])
    node_registry.dirty = False
    yield node_registry


@pytest.fixture(autouse=True)
def no_real_hardware(monkeypatch):
    """A board plugged into the developer's machine must not leak into a test."""
    monkeypatch.setattr(SerialManager, "list_available_ports", staticmethod(lambda: []))


@pytest.fixture(autouse=True)
def isolated_thresholds(tmp_path, monkeypatch):
    from app.main import floodcast_service

    monkeypatch.setattr(floodcast_service, "thresholds_path", tmp_path / "site_thresholds.json")
    saved = floodcast_service.get_site_thresholds()
    monkeypatch.setattr(floodcast_service, "_default_threshold_cm", None)
    yield
    floodcast_service._site_thresholds_cm = saved


def _server_args(database: str):
    return dict(host=settings.DB_HOST, port=settings.DB_PORT, user=settings.DB_USER,
                password=settings.DB_PASSWORD, database=database, timeout=5)


@pytest.fixture(scope="session")
def postgres():
    """Creates the throwaway test database once. CI must have a server; a laptop may not."""
    assert settings.DB_NAME.endswith("_test"), "Refusing to run against a database not named *_test."

    async def create():
        admin = await asyncpg.connect(**_server_args("postgres"))
        try:
            if not await admin.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", settings.DB_NAME):
                await admin.execute(f'CREATE DATABASE "{settings.DB_NAME}"')
        finally:
            await admin.close()

    try:
        asyncio.run(create())
    except (OSError, asyncpg.PostgresError) as exc:
        if os.environ.get("CI"):
            raise
        pytest.skip(f"PostgreSQL is not available: {exc}")
    return settings.DB_NAME


@pytest.fixture
def db(postgres):
    """Runs a coroutine against an empty, migrated database."""

    def run(body):
        async def session():
            from app.db.forecasts_repo import ensure_forecasts_table

            clear_buffer()
            assert await connection.init_db()
            await ensure_forecasts_table()
            async with connection.get_pool().acquire() as conn:
                await conn.execute(f"TRUNCATE {TABLES} RESTART IDENTITY")
            try:
                return await body()
            finally:
                await connection.close_db()

        return asyncio.run(session())

    return run
