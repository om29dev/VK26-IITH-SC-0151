import json
import logging
from typing import Any, Dict, Optional

from app.db.connection import get_pool

logger = logging.getLogger("db.settings_repo")


async def get_setting(key: str) -> Optional[Dict[str, Any]]:
    """Loads a JSONB settings object by key from PostgreSQL."""
    pool = get_pool()
    if not pool:
        return None
    try:
        async with pool.acquire() as conn:
            raw = await conn.fetchval("SELECT value FROM app_settings WHERE key = $1", key)
        if raw is None:
            return None
        return json.loads(raw) if isinstance(raw, str) else dict(raw)
    except Exception as e:
        logger.warning(f"Could not load setting '{key}' from PostgreSQL: {e}")
        return None


async def set_setting(key: str, value: Dict[str, Any]) -> bool:
    """Persists a JSONB settings object by key into PostgreSQL."""
    pool = get_pool()
    if not pool:
        return False
    try:
        payload = json.dumps(value)
        async with pool.acquire() as conn:
            await conn.execute(
                """
                INSERT INTO app_settings (key, value, updated_at)
                VALUES ($1, $2::jsonb, CURRENT_TIMESTAMP)
                ON CONFLICT (key) DO UPDATE SET
                    value = EXCLUDED.value,
                    updated_at = CURRENT_TIMESTAMP
                """,
                key,
                payload,
            )
        return True
    except Exception as e:
        logger.warning(f"Could not save setting '{key}' to PostgreSQL: {e}")
        return False
