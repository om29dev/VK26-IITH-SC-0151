"""
The real backend for the browser tests, on a throwaway database with temporary
settings files. A fake mesh stands in for the serial boards, and a route that
exists only here chooses what they report.
"""
import asyncio
import os
import sys
import tempfile
from pathlib import Path

os.environ["DB_NAME"] = os.environ.get("E2E_DB_NAME", "niriksha_e2e")
os.environ["MQTT_ENABLED"] = "false"
os.environ["AUTH_MODE"] = "off"
os.environ["SAVE_AI_MARKDOWN"] = "false"
os.environ["SERIAL_PORT"] = ""
os.environ["GEOCODER_URL"] = ""
os.environ["BIGDATACLOUD_API_KEY"] = ""
os.environ["BEDROCK_MODEL_ID"] = "e2e.fake-model-v1:0"
os.environ["BEDROCK_GUARDRAIL_ID"] = "e2e-guardrail"

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import asyncpg
import uvicorn

from app.ai import bedrock
from app.core.config import settings
from app.db.schema import create_tables_and_indexes
from app.protocols.normalizer import normalize_mesh_packet
from app.protocols.serial_manager import SerialManager
from app.protocols.stream_source import SERIAL, stream_selector
from tests.support.bedrock import FakeBedrock
from tests.support.fake_mesh import SCENARIOS, FakeMesh

PORT = int(os.environ.get("E2E_PORT", "8000"))
INTERVAL_SEC = 0.5


async def reset_database():
    assert settings.DB_NAME.endswith("_e2e"), "Refusing to empty a database not named *_e2e."
    server = dict(host=settings.DB_HOST, port=settings.DB_PORT, user=settings.DB_USER, password=settings.DB_PASSWORD)
    admin = await asyncpg.connect(database="postgres", **server)
    try:
        await admin.execute(f'DROP DATABASE IF EXISTS "{settings.DB_NAME}" WITH (FORCE)')
        await admin.execute(f'CREATE DATABASE "{settings.DB_NAME}"')
    finally:
        await admin.close()
    conn = await asyncpg.connect(database=settings.DB_NAME, **server)
    try:
        await create_tables_and_indexes(conn)
    finally:
        await conn.close()


async def report(mesh: FakeMesh, ingest):
    while True:
        mesh.tick += 1
        for node in mesh.registry.nodes():
            await ingest(normalize_mesh_packet(mesh.packet(node), source="SERIAL:fake", seq=mesh.tick))
        await asyncio.sleep(INTERVAL_SEC)


async def serve():
    await reset_database()
    scratch = Path(tempfile.mkdtemp(prefix="niriksha-e2e-"))
    stream_selector.path = scratch / "stream_source.json"
    stream_selector.select(SERIAL)
    SerialManager.list_available_ports = staticmethod(lambda: [])

    bedrock.aws_client = lambda _service: FakeBedrock()
    from app import main

    main.floodcast_service.thresholds_path = scratch / "site_thresholds.json"
    mesh = FakeMesh(main.node_registry)

    @main.app.post("/test/scenario/{name}")
    async def choose_scenario(name: str):
        assert name in SCENARIOS
        mesh.scenario = name
        return {"scenario": name}

    boards = asyncio.create_task(report(mesh, main.ingest_packet))
    try:
        await uvicorn.Server(uvicorn.Config(main.app, host="127.0.0.1", port=PORT, log_level="warning")).serve()
    finally:
        boards.cancel()


if __name__ == "__main__":
    asyncio.run(serve(), loop_factory=asyncio.SelectorEventLoop if sys.platform == "win32" else None)
