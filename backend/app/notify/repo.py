"""call_contact, phone_verification, call_dispatch and call_attempt."""
import datetime
import uuid
from typing import Any, Dict, List, Optional

import asyncpg

from app.auth.principal import ADMIN, Principal
from app.auth.repo import pool, serialize, write_audit

from .phone import code_matches, hash_code

CODE_TTL = datetime.timedelta(minutes=10)
MAX_CODE_ATTEMPTS = 5
_CONTACT_COLUMNS = "id, label, phone_last4, network_ids, verified, enabled, added_by, created_at, updated_at"


class VerificationFailed(ValueError):
    pass


# ---- call list -------------------------------------------------------

async def list_contacts() -> List[Dict[str, Any]]:
    async with pool().acquire() as conn:
        rows = await conn.fetch(f"SELECT {_CONTACT_COLUMNS} FROM call_contact ORDER BY lower(label)")
    return [serialize(r) for r in rows]


async def create_contact(actor: Principal, label: str, phone_cipher: str, last4: str,
                         network_ids: List[int], enabled: bool) -> Dict[str, Any]:
    async with pool().acquire() as conn:
        async with conn.transaction():
            added_by = await conn.fetchval("SELECT id FROM app_user WHERE cognito_sub = $1", actor.sub)
            row = serialize(await conn.fetchrow(f"""
                INSERT INTO call_contact (label, phone_cipher, phone_last4, network_ids, enabled, added_by)
                VALUES ($1, $2, $3, $4, $5, $6) RETURNING {_CONTACT_COLUMNS}
            """, label, phone_cipher, last4, network_ids, enabled, added_by))
            await write_audit(conn, actor, "call_contact.create", f"call_contact:{row['id']}", None, row)
    return row


async def update_contact(actor: Principal, contact_id: uuid.UUID, changes: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    allowed = {"label", "network_ids", "enabled", "phone_cipher", "phone_last4"}
    if not changes or set(changes) - allowed:
        raise ValueError("Nothing to change.")
    if "phone_cipher" in changes:
        changes = {**changes, "verified": False}
    assignments = ", ".join(f"{column} = ${i}" for i, column in enumerate(changes, start=2))
    async with pool().acquire() as conn:
        async with conn.transaction():
            before = serialize(await conn.fetchrow(
                f"SELECT {_CONTACT_COLUMNS} FROM call_contact WHERE id = $1 FOR UPDATE", contact_id))
            if before is None:
                return None
            after = serialize(await conn.fetchrow(
                f"UPDATE call_contact SET {assignments}, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING {_CONTACT_COLUMNS}",
                contact_id, *changes.values()))
            await write_audit(conn, actor, "call_contact.update", f"call_contact:{contact_id}", before, after)
    return after


async def delete_contact(actor: Principal, contact_id: uuid.UUID) -> bool:
    async with pool().acquire() as conn:
        async with conn.transaction():
            before = serialize(await conn.fetchrow(
                f"DELETE FROM call_contact WHERE id = $1 RETURNING {_CONTACT_COLUMNS}", contact_id))
            if before is None:
                return False
            await conn.execute("DELETE FROM phone_verification WHERE target_kind = 'contact' AND target_id = $1", contact_id)
            await write_audit(conn, actor, "call_contact.delete", f"call_contact:{contact_id}", before, None)
    return True


async def contact_phone_cipher(contact_id: uuid.UUID) -> Optional[str]:
    async with pool().acquire() as conn:
        return await conn.fetchval("SELECT phone_cipher FROM call_contact WHERE id = $1", contact_id)


# ---- verification codes ----------------------------------------------

async def store_code(kind: str, target_id: uuid.UUID, code: str):
    async with pool().acquire() as conn:
        await conn.execute("""
            INSERT INTO phone_verification (target_kind, target_id, code_hash, expires_at, attempts)
            VALUES ($1, $2, $3, $4, 0)
            ON CONFLICT (target_kind, target_id) DO UPDATE
                SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, attempts = 0
        """, kind, target_id, hash_code(code), datetime.datetime.now(datetime.timezone.utc) + CODE_TTL)


async def check_code(actor: Principal, kind: str, target_id: uuid.UUID, code: str) -> Dict[str, Any]:
    """Marks the number verified when the code matches. Five wrong tries or ten minutes void the code."""
    async with pool().acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow("""
                SELECT code_hash, expires_at, attempts FROM phone_verification
                WHERE target_kind = $1 AND target_id = $2 FOR UPDATE
            """, kind, target_id)
            if row is None:
                raise VerificationFailed("No code is waiting for this number. Send a new one.")
            if row["expires_at"] < datetime.datetime.now(datetime.timezone.utc) or row["attempts"] >= MAX_CODE_ATTEMPTS:
                await conn.execute("DELETE FROM phone_verification WHERE target_kind = $1 AND target_id = $2", kind, target_id)
                raise VerificationFailed("The code has expired. Send a new one.")
            if not code_matches(code, row["code_hash"]):
                await conn.execute("""
                    UPDATE phone_verification SET attempts = attempts + 1 WHERE target_kind = $1 AND target_id = $2
                """, kind, target_id)
                await write_audit(conn, actor, f"{kind}.phone.verify_failed", f"{kind}:{target_id}")
                # The failed attempt must be kept, so this is not raised inside the transaction
                failed = True
            else:
                failed = False
                await conn.execute("DELETE FROM phone_verification WHERE target_kind = $1 AND target_id = $2", kind, target_id)
                if kind == "contact":
                    after = serialize(await conn.fetchrow(f"""
                        UPDATE call_contact SET verified = TRUE, updated_at = CURRENT_TIMESTAMP
                        WHERE id = $1 RETURNING {_CONTACT_COLUMNS}
                    """, target_id))
                else:
                    after = serialize(await conn.fetchrow("""
                        UPDATE app_user SET phone_verified = TRUE, updated_at = CURRENT_TIMESTAMP
                        WHERE id = $1 RETURNING id, display_name, phone_last4, phone_verified, call_enabled
                    """, target_id))
                await write_audit(conn, actor, f"{kind}.phone.verify", f"{kind}:{target_id}", None, after)
    if failed:
        raise VerificationFailed("That code is not right.")
    return after


# ---- calls -----------------------------------------------------------

async def alert_for_call(alert_id: int) -> Optional[Dict[str, Any]]:
    """The alert with the number and network of its node. Never the node's name."""
    async with pool().acquire() as conn:
        row = await conn.fetchrow("""
            SELECT a.id, a.status, a.severity, a.alert_type, a.pole_id, n.number AS node_number, n.network
            FROM alerts a LEFT JOIN nodes n ON n.uid = a.pole_id
            WHERE a.id = $1
        """, alert_id)
    return dict(row) if row else None


async def recipients(network: Optional[int]) -> List[Dict[str, Any]]:
    """Verified users who opted in, plus enabled verified contacts covering the network (empty = all)."""
    async with pool().acquire() as conn:
        rows = await conn.fetch("""
            SELECT 'user' AS kind, id, phone_cipher FROM app_user
            WHERE NOT disabled AND phone_verified AND call_enabled AND phone_cipher IS NOT NULL
            UNION ALL
            SELECT 'contact' AS kind, id, phone_cipher FROM call_contact
            WHERE enabled AND verified AND (cardinality(network_ids) = 0 OR $1::int = ANY(network_ids))
        """, network)
    return [dict(r) for r in rows]


async def escalation_recipients() -> List[Dict[str, Any]]:
    async with pool().acquire() as conn:
        rows = await conn.fetch("""
            SELECT 'user' AS kind, id, phone_cipher FROM app_user
            WHERE role = $1 AND NOT disabled AND phone_verified AND phone_cipher IS NOT NULL
        """, ADMIN)
    return [dict(r) for r in rows]


async def claim_round(alert_id: int, round_no: int) -> bool:
    """At most one worker runs each round of each alert, however often the message is delivered."""
    async with pool().acquire() as conn:
        async with conn.transaction():
            await conn.execute("INSERT INTO call_dispatch (alert_id) VALUES ($1) ON CONFLICT DO NOTHING", alert_id)
            claimed = await conn.fetchval("""
                UPDATE call_dispatch SET rounds_done = $2, updated_at = CURRENT_TIMESTAMP
                WHERE alert_id = $1 AND rounds_done = $2 - 1 AND state = 'CALLING'
                RETURNING alert_id
            """, alert_id, round_no)
    return claimed is not None


async def finish_dispatch(alert_id: int, state: str):
    async with pool().acquire() as conn:
        await conn.execute(
            "UPDATE call_dispatch SET state = $2, updated_at = CURRENT_TIMESTAMP WHERE alert_id = $1", alert_id, state)


async def dispatch_state(alert_id: int) -> Optional[Dict[str, Any]]:
    async with pool().acquire() as conn:
        return serialize(await conn.fetchrow("SELECT * FROM call_dispatch WHERE alert_id = $1", alert_id))


async def record_attempt(alert_id: int, kind: str, target_id: uuid.UUID, round_no: int,
                         message_id: Optional[str], status: str, error: Optional[str] = None):
    async with pool().acquire() as conn:
        try:
            await conn.execute("""
                INSERT INTO call_attempt (alert_id, target_kind, target_id, round, message_id, status, error)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
            """, alert_id, kind, target_id, round_no, message_id, status, error)
        except asyncpg.UniqueViolationError:
            pass


async def attempts_for(alert_id: int) -> List[Dict[str, Any]]:
    async with pool().acquire() as conn:
        rows = await conn.fetch(
            "SELECT * FROM call_attempt WHERE alert_id = $1 ORDER BY round, target_kind, at", alert_id)
    return [serialize(r) for r in rows]
