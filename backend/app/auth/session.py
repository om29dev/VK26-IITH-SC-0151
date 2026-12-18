"""
The signed session cookie and the app_user row that mirrors each Cognito user.
Every account has the same, full access.
"""
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import asyncpg
import jwt

from app.core.config import BACKEND_DIR, settings

from .principal import ADMIN, Principal
from .repo import pool

SESSION_COOKIE = "niriksha_session"
SESSION_TTL_SEC = 7 * 24 * 3600

_secret: Optional[str] = None


def _signing_secret() -> str:
    """AUTH_SECRET, else a random key created once and kept beside the other runtime files."""
    global _secret
    if _secret is None:
        _secret = settings.AUTH_SECRET
    if not _secret:
        path = BACKEND_DIR / "data" / "auth_secret"
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            with path.open("x", encoding="ascii") as handle:
                handle.write(secrets.token_hex(32))
        except FileExistsError:
            pass
        _secret = path.read_text(encoding="ascii").strip()
    return _secret


async def mirror(attributes: dict) -> asyncpg.Record:
    """
    The app_user row of a user Cognito has just signed in. Matched by the confirmed
    email, so a person an admin added earlier keeps their row.
    """
    email = attributes["email"].lower()
    async with pool().acquire() as conn:
        return await conn.fetchrow("""
            INSERT INTO app_user (cognito_sub, email, display_name, role, email_verified)
            VALUES ($1, $2, $3, $4, TRUE)
            ON CONFLICT (lower(email)) WHERE email IS NOT NULL DO UPDATE SET
                cognito_sub = EXCLUDED.cognito_sub, email_verified = TRUE, updated_at = CURRENT_TIMESTAMP
            RETURNING id, cognito_sub, email, display_name, session_version, disabled, phone_cipher, phone_verified
        """, attributes["sub"], email, attributes.get("name") or email, ADMIN)


async def save_phone(user_id, birthdate, phone_cipher: str, phone_last4: str, verified: bool):
    async with pool().acquire() as conn:
        await conn.execute("""
            UPDATE app_user SET birthdate = COALESCE($2, birthdate), phone_cipher = $3, phone_last4 = $4,
                   phone_verified = $5, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
        """, user_id, birthdate, phone_cipher, phone_last4, verified)


async def end_sessions(email: str):
    """Signs out every existing session of this account."""
    async with pool().acquire() as conn:
        sub = await conn.fetchval(
            "UPDATE app_user SET session_version = session_version + 1 WHERE lower(email) = $1 RETURNING cognito_sub",
            email)
    forget(sub)


def session_token(row: asyncpg.Record, jti: Optional[str] = None) -> str:
    claims = {
        "sub": row["cognito_sub"],
        "ver": row["session_version"],
        "jti": jti or uuid.uuid4().hex,
        "exp": int(time.time()) + SESSION_TTL_SEC,
    }
    return jwt.encode(claims, _signing_secret(), algorithm="HS256")


def decode_session_jti(token: Optional[str]) -> Optional[str]:
    if not token:
        return None
    try:
        claims = jwt.decode(token, _signing_secret(), algorithms=["HS256"], options={"require": ["exp", "sub"]})
        jti = claims.get("jti")
        return str(jti) if jti else None
    except jwt.PyJWTError:
        return None


async def record_session(user_id: uuid.UUID, jti: str, user_agent: Optional[str] = None, ip_address: Optional[str] = None):
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=SESSION_TTL_SEC)
    async with pool().acquire() as conn:
        await conn.execute(
            """
            INSERT INTO user_session (user_id, jti, user_agent, ip_address, expires_at)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (jti) DO NOTHING
            """,
            user_id, jti, (user_agent or "")[:255] or None, (ip_address or "")[:64] or None, expires_at,
        )


def _session_dict(row: asyncpg.Record, current_jti: Optional[str] = None) -> Dict[str, Any]:
    return {
        "id": str(row["id"]),
        "user_agent": row["user_agent"],
        "ip_address": row["ip_address"],
        "created_at": row["created_at"].isoformat(),
        "last_seen_at": row["last_seen_at"].isoformat(),
        "expires_at": row["expires_at"].isoformat(),
        "is_current": bool(current_jti and row["jti"] == current_jti),
    }


async def list_sessions(user_id: uuid.UUID, current_jti: Optional[str] = None) -> List[Dict[str, Any]]:
    async with pool().acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, jti, user_agent, ip_address, created_at, last_seen_at, expires_at
            FROM user_session
            WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP
            ORDER BY last_seen_at DESC
            """,
            user_id,
        )
    return [_session_dict(r, current_jti) for r in rows]


async def revoke_session(user_id: uuid.UUID, session_id: uuid.UUID) -> bool:
    async with pool().acquire() as conn:
        row = await conn.fetchrow(
            """
            UPDATE user_session
            SET revoked_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
            RETURNING jti
            """,
            session_id, user_id,
        )
    if row:
        _revoked_jtis.add(row["jti"])
        return True
    return False


async def discard_other_sessions(user_id: uuid.UUID, current_jti: Optional[str]) -> int:
    async with pool().acquire() as conn:
        if current_jti:
            rows = await conn.fetch(
                """
                UPDATE user_session
                SET revoked_at = CURRENT_TIMESTAMP
                WHERE user_id = $1 AND revoked_at IS NULL AND jti <> $2
                RETURNING jti
                """,
                user_id, current_jti,
            )
        else:
            rows = await conn.fetch(
                """
                UPDATE user_session
                SET revoked_at = CURRENT_TIMESTAMP
                WHERE user_id = $1 AND revoked_at IS NULL
                RETURNING jti
                """,
                user_id,
            )
    for r in rows:
        _revoked_jtis.add(r["jti"])
    return len(rows)


async def revoke_all_user_sessions(user_id: uuid.UUID) -> int:
    async with pool().acquire() as conn:
        rows = await conn.fetch(
            """
            UPDATE user_session
            SET revoked_at = CURRENT_TIMESTAMP
            WHERE user_id = $1 AND revoked_at IS NULL
            RETURNING jti
            """,
            user_id,
        )
        sub = await conn.fetchval(
            "UPDATE app_user SET session_version = session_version + 1 WHERE id = $1 RETURNING cognito_sub",
            user_id,
        )
    for r in rows:
        _revoked_jtis.add(r["jti"])
    forget(sub)
    return len(rows)


_sessions: dict = {}
_revoked_jtis: set = set()


def forget(sub: Optional[str]):
    _sessions.pop(sub or "", None)


async def session_principal(token: Optional[str]) -> Optional[Principal]:
    """Who the cookie belongs to, or None when it is missing, expired, revoked or disabled."""
    if not token:
        return None
    try:
        claims = jwt.decode(token, _signing_secret(), algorithms=["HS256"], options={"require": ["exp", "sub"]})
    except jwt.PyJWTError:
        return None
    sub = claims["sub"]
    jti = claims.get("jti")
    if jti and jti in _revoked_jtis:
        return None
    cached = _sessions.get(sub)
    if cached is None or time.monotonic() - cached[0] >= 30:
        async with pool().acquire() as conn:
            row = await conn.fetchrow(
                "SELECT display_name, email, session_version, disabled FROM app_user WHERE cognito_sub = $1", sub)
        cached = _sessions[sub] = (time.monotonic(), row)
    row = cached[1]
    if row is None or row["disabled"] or row["session_version"] != claims.get("ver"):
        return None
    return Principal(sub=sub, role=ADMIN, name=row["display_name"], email=row["email"] or "", groups=[ADMIN])
