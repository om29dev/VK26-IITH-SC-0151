import asyncio

from app.cache import check_rate_limit, is_redis_connected
from app.core.config import settings


def test_rate_limit_fallback_enforces_cap():
    async def run():
        key = "test-client:api"
        for i in range(5):
            allowed, remaining = await check_rate_limit(key, limit=5, window_sec=60)
            assert allowed is True
            assert remaining == 4 - i

        allowed, remaining = await check_rate_limit(key, limit=5, window_sec=60)
        assert allowed is False
        assert remaining == 0

    asyncio.run(run())


def test_redis_config_defaults():
    assert isinstance(settings.REDIS_URL, str)
    assert settings.RATE_LIMIT_REQUESTS > 0
    assert settings.RATE_LIMIT_WINDOW_SEC > 0
    assert isinstance(is_redis_connected(), bool)
