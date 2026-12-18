"""
One event loop per Lambda execution environment, so the asyncpg pool opened on
a cold start is reused by every later invocation in the same environment.
"""
import asyncio
import logging
from typing import Any, Awaitable, Callable, Optional

from app.db import connection

logger = logging.getLogger("lambdas")
logging.getLogger().setLevel(logging.INFO)

_loop: Optional[asyncio.AbstractEventLoop] = None


def run(coro_factory: Callable[[], Awaitable[Any]]) -> Any:
    global _loop
    if _loop is None or _loop.is_closed():
        _loop = asyncio.new_event_loop()
    return _loop.run_until_complete(coro_factory())


async def ensure_database():
    """Opens the pool once. Without a database the handler fails, so the event source retries."""
    if connection.get_pool() is None and not await connection.init_db():
        raise RuntimeError("PostgreSQL is not reachable.")
