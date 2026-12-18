import asyncio
import json
import logging
import time
from typing import Any, Awaitable, Callable, Dict, Optional

import redis.asyncio as aioredis

from app.core.config import settings

logger = logging.getLogger("cache.redis")

WS_PUBSUB_CHANNEL = "niriksha:ws_broadcast"

_redis: Optional[aioredis.Redis] = None
_memory_rate_limits: Dict[str, tuple[int, float]] = {}


def get_redis() -> Optional[aioredis.Redis]:
    return _redis


def is_redis_connected() -> bool:
    return _redis is not None


async def init_redis() -> Optional[aioredis.Redis]:
    """Connects to Redis if enabled and reachable; otherwise falls back cleanly."""
    global _redis
    if not settings.REDIS_ENABLED or not settings.REDIS_URL:
        _redis = None
        return None
    try:
        client = aioredis.from_url(
            settings.REDIS_URL,
            encoding="utf-8",
            decode_responses=True,
            socket_connect_timeout=2.0,
            socket_timeout=2.0,
        )
        await client.ping()
        _redis = client
        logger.info("Redis connected at %s", settings.REDIS_URL)
        return _redis
    except Exception as exc:
        logger.warning("Redis unavailable (%s). Using local in-memory fallback.", exc)
        _redis = None
        return None


async def close_redis():
    global _redis
    if _redis is not None:
        try:
            await _redis.aclose()
        except Exception:
            pass
        _redis = None
        logger.info("Redis connection closed.")


async def cache_get(key: str) -> Optional[Any]:
    if _redis is None:
        return None
    try:
        raw = await _redis.get(key)
        return json.loads(raw) if raw is not None else None
    except Exception as exc:
        logger.debug("Redis cache_get failed for %s: %s", key, exc)
        return None


async def cache_set(key: str, value: Any, ttl_sec: int = 30) -> bool:
    if _redis is None:
        return False
    try:
        await _redis.set(key, json.dumps(value), ex=ttl_sec)
        return True
    except Exception as exc:
        logger.debug("Redis cache_set failed for %s: %s", key, exc)
        return False


async def cache_delete(key: str) -> None:
    if _redis is None:
        return
    try:
        await _redis.delete(key)
    except Exception:
        pass


async def check_rate_limit(identifier: str, limit: int, window_sec: int) -> tuple[bool, int]:
    """
    Fixed-window rate limiter backed by Redis (with in-memory fallback).
    Returns (allowed, remaining).
    """
    if _redis is not None:
        key = f"rl:{identifier}:{int(time.time() // max(1, window_sec))}"
        try:
            pipe = _redis.pipeline()
            pipe.incr(key)
            pipe.expire(key, window_sec)
            count, _ = await pipe.execute()
            remaining = max(0, limit - int(count))
            return int(count) <= limit, remaining
        except Exception as exc:
            logger.debug("Redis rate limit failed, falling back to memory: %s", exc)

    now = time.monotonic()
    count, expires_at = _memory_rate_limits.get(identifier, (0, now + window_sec))
    if now >= expires_at:
        count = 0
        expires_at = now + window_sec
    count += 1
    _memory_rate_limits[identifier] = (count, expires_at)
    if len(_memory_rate_limits) > 10000:
        _memory_rate_limits.clear()
    return count <= limit, max(0, limit - count)


async def publish_ws_event(instance_id: str, payload: Dict[str, Any]) -> None:
    if _redis is None:
        return
    try:
        envelope = json.dumps({"origin": instance_id, "payload": payload})
        await _redis.publish(WS_PUBSUB_CHANNEL, envelope)
    except Exception as exc:
        logger.debug("Redis WS publish failed: %s", exc)


async def subscribe_ws_events(
    instance_id: str,
    on_message: Callable[[Dict[str, Any]], Awaitable[None]],
) -> None:
    """Listens to Redis Pub/Sub and forwards events emitted by other backend replicas."""
    if _redis is None:
        return
    pubsub = _redis.pubsub()
    await pubsub.subscribe(WS_PUBSUB_CHANNEL)
    try:
        async for msg in pubsub.listen():
            if msg.get("type") != "message":
                continue
            try:
                data = json.loads(msg["data"])
                if data.get("origin") == instance_id:
                    continue
                payload = data.get("payload")
                if isinstance(payload, dict):
                    await on_message(payload)
            except Exception as exc:
                logger.debug("Ignoring malformed WS Pub/Sub message: %s", exc)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("Redis WS Pub/Sub listener stopped: %s", exc)
    finally:
        try:
            await pubsub.unsubscribe(WS_PUBSUB_CHANNEL)
            await pubsub.aclose()
        except Exception:
            pass
