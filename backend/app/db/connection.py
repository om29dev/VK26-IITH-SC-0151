import asyncio
import logging
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, Optional
import asyncpg
from dotenv import set_key

from app.core.config import settings

logger = logging.getLogger("db.connection")

_pool: Optional[asyncpg.Pool] = None


def get_pool() -> Optional[asyncpg.Pool]:
    """Returns current active asyncpg connection pool."""
    return _pool


def get_db_config() -> Dict[str, Any]:
    """Returns database configuration without exposing plain passwords."""
    return {
        "host": settings.DB_HOST,
        "port": settings.DB_PORT,
        "user": settings.DB_USER,
        "database": settings.DB_NAME,
        "min_pool_size": settings.DB_MIN_POOL,
        "max_pool_size": settings.DB_MAX_POOL,
        "connected": _pool is not None and not _pool._closed
    }


async def init_db() -> asyncpg.Pool:
    """Initializes asyncpg pool and applies database schema migrations."""
    global _pool
    from app.db.schema import create_tables_and_indexes

    try:
        logger.info(f"Connecting to PostgreSQL at {settings.DB_USER}@{settings.DB_HOST}:{settings.DB_PORT}/{settings.DB_NAME}")
        _pool = await asyncpg.create_pool(
            host=settings.DB_HOST,
            port=settings.DB_PORT,
            user=settings.DB_USER,
            password=settings.DB_PASSWORD,
            database=settings.DB_NAME,
            min_size=settings.DB_MIN_POOL,
            max_size=settings.DB_MAX_POOL,
            command_timeout=10
        )

        async with _pool.acquire() as conn:
            await create_tables_and_indexes(conn)
        logger.info("PostgreSQL connection pool initialized and schema verified.")
        return _pool
    except Exception as e:
        logger.warning(f"PostgreSQL not reachable ({e}). Operating in memory/live broadcast fallback mode.")
        _pool = None
        return None


async def keep_trying_to_connect(on_connected: Optional[Callable[[], Awaitable[Any]]] = None):
    """
    Runs while PostgreSQL is unreachable: retries with a growing pause, then
    calls `on_connected` once and ends. Buffered telemetry is written by the
    flush worker as soon as the pool exists.
    """
    delay = 2.0
    while _pool is None:
        await asyncio.sleep(delay)
        if _pool is not None:
            break  # connected meanwhile, e.g. from the Settings page
        if await init_db():
            logger.info("PostgreSQL is reachable again.")
            break
        delay = min(delay * 2, max(2.0, settings.DB_RETRY_MAX_SEC))
    if on_connected:
        try:
            await on_connected()
        except Exception as e:
            logger.error(f"Database reconnected, but restoring state failed: {e}")


async def close_db():
    """Safely flushes memory buffers and closes the database connection pool."""
    global _pool
    from app.db.buffer import flush_buffer_now

    await flush_buffer_now()
    if _pool:
        await _pool.close()
        _pool = None
        logger.info("PostgreSQL connection pool closed successfully.")


async def reconnect_db(host: str, port: int, user: str, password: str, database: str) -> Dict[str, Any]:
    """Tests new database credentials, updates .env file, and restarts the pool."""
    global _pool
    from app.db.schema import create_tables_and_indexes
    from app.db.buffer import flush_buffer_now

    for name, value in (("Host", host), ("User", user), ("Password", password), ("Database", database)):
        check_env_value(name, value)

    # 1. Verify credentials on a temporary connection
    test_conn = await asyncpg.connect(
        host=host, port=port, user=user, password=password, database=database, timeout=5.0
    )
    try:
        await test_conn.execute("SELECT 1;")
    finally:
        await test_conn.close()

    # 2. Flush in-flight data and tear down old pool
    if _pool:
        await flush_buffer_now()
        await _pool.close()

    # 3. Update runtime settings
    settings.DB_HOST = host
    settings.DB_PORT = port
    settings.DB_USER = user
    settings.DB_PASSWORD = password
    settings.DB_NAME = database

    # 4. Spin up new pool
    _pool = await asyncpg.create_pool(
        host=host, port=port, user=user, password=password, database=database,
        min_size=settings.DB_MIN_POOL, max_size=settings.DB_MAX_POOL, command_timeout=60
    )

    async with _pool.acquire() as conn:
        await create_tables_and_indexes(conn)

    # 5. Persist to .env
    _persist_env_credentials(host, port, user, password, database)
    return {"status": "success", "message": f"Connected to PostgreSQL [{user}@{host}:{port}/{database}]"}


ENV_PATH = Path(__file__).resolve().parents[2] / ".env"


def check_env_value(name: str, value: str):
    """
    Refuses values `.env` cannot hold as typed: a line break would start a new
    setting and python-dotenv expands `${...}` even inside quotes.
    """
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise ValueError(f"{name} cannot contain line breaks or control characters.")
    if "${" in value:
        raise ValueError(f"{name} cannot contain '${{'.")


def _persist_env_credentials(host: str, port: int, user: str, password: str, database: str):
    """Writes the new connection into an existing .env, every value quoted and escaped."""
    if not ENV_PATH.exists():
        return
    updates = {"DB_HOST": host, "DB_PORT": str(port), "DB_USER": user, "DB_PASSWORD": password, "DB_NAME": database}
    try:
        for key, value in updates.items():
            check_env_value(key, value)
            set_key(ENV_PATH, key, value, quote_mode="always")
    except (OSError, ValueError) as e:
        logger.warning(f"Could not persist new credentials to .env: {e}")
