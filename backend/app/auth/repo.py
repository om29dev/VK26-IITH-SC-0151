"""app_user and audit_log. Every change is written together with its audit row, in one transaction."""
import json
import uuid
from typing import Any, Dict, List, Optional

import asyncpg

from app.db.connection import get_pool

from .principal import Principal

_USER_COLUMNS = ("id, cognito_sub, email, display_name, role, phone_last4, phone_verified, "
                 "call_enabled, disabled, created_at, updated_at")


class DatabaseUnavailable(RuntimeError):
    pass


def pool() -> asyncpg.Pool:
    current = get_pool()
    if current is None:
        raise DatabaseUnavailable("The database is not connected.")
    return current


def serialize(row: Optional[asyncpg.Record]) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    item = dict(row)
    for key, value in item.items():
        if isinstance(value, uuid.UUID):
            item[key] = str(value)
        elif hasattr(value, "isoformat"):
            item[key] = value.isoformat()
    return item


async def write_audit(conn: asyncpg.Connection, actor: Principal, action: str, target: str,
                      before: Optional[Dict[str, Any]] = None, after: Optional[Dict[str, Any]] = None):
    """`before`/`after` must never hold a phone number or code; callers pass the serialized public row."""
    actor_id = await conn.fetchval("SELECT id FROM app_user WHERE cognito_sub = $1", actor.sub)
    await conn.execute(
        "INSERT INTO audit_log (actor, actor_label, action, target, before, after) VALUES ($1, $2, $3, $4, $5, $6)",
        actor_id, actor.label, action, target,
        json.dumps(before, default=str) if before is not None else None,
        json.dumps(after, default=str) if after is not None else None)


async def user_is_disabled(sub: str) -> bool:
    current = get_pool()
    if current is None:
        return False
    async with current.acquire() as conn:
        return bool(await conn.fetchval("SELECT disabled FROM app_user WHERE cognito_sub = $1", sub))


async def ensure_user(principal: Principal) -> Dict[str, Any]:
    """The signed-in person's row, created on first visit. The role follows the identity provider."""
    async with pool().acquire() as conn:
        row = await conn.fetchrow(f"""
            INSERT INTO app_user (cognito_sub, email, display_name, role)
            VALUES ($1, NULLIF($2, ''), $3, $4)
            ON CONFLICT (cognito_sub) DO UPDATE SET
                role = EXCLUDED.role,
                email = COALESCE(app_user.email, EXCLUDED.email),
                updated_at = CASE WHEN app_user.role = EXCLUDED.role THEN app_user.updated_at ELSE CURRENT_TIMESTAMP END
            RETURNING {_USER_COLUMNS}
        """, principal.sub, principal.email, principal.label, principal.role or "viewer")
    return serialize(row)


async def list_users() -> List[Dict[str, Any]]:
    async with pool().acquire() as conn:
        rows = await conn.fetch(f"SELECT {_USER_COLUMNS} FROM app_user ORDER BY lower(display_name)")
    return [serialize(r) for r in rows]


async def get_user(user_id: uuid.UUID) -> Optional[Dict[str, Any]]:
    async with pool().acquire() as conn:
        return serialize(await conn.fetchrow(f"SELECT {_USER_COLUMNS} FROM app_user WHERE id = $1", user_id))


async def create_user(actor: Principal, display_name: str, email: Optional[str], role: str,
                      cognito_sub: Optional[str]) -> Dict[str, Any]:
    async with pool().acquire() as conn:
        async with conn.transaction():
            row = serialize(await conn.fetchrow(f"""
                INSERT INTO app_user (cognito_sub, email, display_name, role) VALUES ($1, $2, $3, $4)
                RETURNING {_USER_COLUMNS}
            """, cognito_sub, email, display_name, role))
            await write_audit(conn, actor, "user.create", f"user:{row['id']}", None, row)
    return row


async def update_user(actor: Principal, user_id: uuid.UUID, changes: Dict[str, Any], action: str) -> Optional[Dict[str, Any]]:
    allowed = {"display_name", "role", "disabled", "call_enabled", "cognito_sub"}
    if not changes or set(changes) - allowed:
        raise ValueError("Nothing to change.")
    assignments = ", ".join(f"{column} = ${i}" for i, column in enumerate(changes, start=2))
    async with pool().acquire() as conn:
        async with conn.transaction():
            before = serialize(await conn.fetchrow(f"SELECT {_USER_COLUMNS} FROM app_user WHERE id = $1 FOR UPDATE", user_id))
            if before is None:
                return None
            after = serialize(await conn.fetchrow(
                f"UPDATE app_user SET {assignments}, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING {_USER_COLUMNS}",
                user_id, *changes.values()))
            await write_audit(conn, actor, action, f"user:{user_id}", before, after)
    return after


async def set_user_phone(actor: Principal, user_id: uuid.UUID, phone_cipher: str, last4: str) -> Dict[str, Any]:
    """A new number is unverified and cannot be called until its code is confirmed."""
    async with pool().acquire() as conn:
        async with conn.transaction():
            before = serialize(await conn.fetchrow(f"SELECT {_USER_COLUMNS} FROM app_user WHERE id = $1 FOR UPDATE", user_id))
            after = serialize(await conn.fetchrow(f"""
                UPDATE app_user SET phone_cipher = $2, phone_last4 = $3, phone_verified = FALSE, call_enabled = FALSE,
                       updated_at = CURRENT_TIMESTAMP
                WHERE id = $1 RETURNING {_USER_COLUMNS}
            """, user_id, phone_cipher, last4))
            await write_audit(conn, actor, "user.phone.set", f"user:{user_id}", before, after)
    return after


async def user_phone_cipher(user_id: uuid.UUID) -> Optional[str]:
    async with pool().acquire() as conn:
        return await conn.fetchval("SELECT phone_cipher FROM app_user WHERE id = $1", user_id)


async def recent_audit(limit: int = 100) -> List[Dict[str, Any]]:
    async with pool().acquire() as conn:
        rows = await conn.fetch(
            "SELECT id, actor, actor_label, action, target, before, after, at FROM audit_log ORDER BY id DESC LIMIT $1", limit)
    items = []
    for row in rows:
        item = serialize(row)
        for key in ("before", "after"):
            if isinstance(item[key], str):
                item[key] = json.loads(item[key])
        items.append(item)
    return items
