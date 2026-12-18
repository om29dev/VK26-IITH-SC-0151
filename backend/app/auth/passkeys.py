"""
Registering the platform authenticator (fingerprint, face, Windows Hello) used as
the second factor at sign-in. The Cognito custom-challenge Lambdas read the
credentials stored here. The pending challenge lives in the database, so any
API task behind the load balancer can finish the ceremony.
"""
import datetime
import json
import os
import uuid
from typing import Any, Dict, List

from webauthn import generate_registration_options, options_to_json, verify_registration_response
from webauthn.helpers.structs import (
    AuthenticatorAttachment,
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from .principal import Principal
from .repo import pool, serialize, write_audit

CHALLENGE_TTL = datetime.timedelta(minutes=5)
RP_NAME = "NIRIKSHA"


def relying_party() -> Dict[str, Any]:
    rp_id = os.getenv("WEBAUTHN_RP_ID", "localhost").strip()
    origins = [o.strip() for o in os.getenv("WEBAUTHN_ORIGIN", "http://localhost:5173").split(",") if o.strip()]
    return {"rp_id": rp_id, "origins": origins}


async def registration_options(user: Dict[str, Any]) -> str:
    user_id = uuid.UUID(user["id"])
    async with pool().acquire() as conn:
        existing = await conn.fetch("SELECT credential_id FROM webauthn_credential WHERE user_id = $1", user_id)
        options = generate_registration_options(
            rp_id=relying_party()["rp_id"], rp_name=RP_NAME, user_id=user_id.bytes,
            user_name=user.get("email") or user["display_name"], user_display_name=user["display_name"],
            authenticator_selection=AuthenticatorSelectionCriteria(
                authenticator_attachment=AuthenticatorAttachment.PLATFORM,
                resident_key=ResidentKeyRequirement.DISCOURAGED,
                user_verification=UserVerificationRequirement.REQUIRED),
            exclude_credentials=[PublicKeyCredentialDescriptor(id=bytes(r["credential_id"])) for r in existing])
        await conn.execute("""
            INSERT INTO webauthn_challenge (user_id, challenge, expires_at) VALUES ($1, $2, $3)
            ON CONFLICT (user_id) DO UPDATE SET challenge = EXCLUDED.challenge, expires_at = EXCLUDED.expires_at
        """, user_id, options.challenge, datetime.datetime.now(datetime.timezone.utc) + CHALLENGE_TTL)
    return options_to_json(options)


async def register(actor: Principal, user: Dict[str, Any], credential: Dict[str, Any]) -> Dict[str, Any]:
    user_id = uuid.UUID(user["id"])
    rp = relying_party()
    async with pool().acquire() as conn:
        async with conn.transaction():
            pending = await conn.fetchrow(
                "DELETE FROM webauthn_challenge WHERE user_id = $1 RETURNING challenge, expires_at", user_id)
            if pending is None or pending["expires_at"] < datetime.datetime.now(datetime.timezone.utc):
                raise ValueError("Start the registration again: the request has expired.")
            try:
                verified = verify_registration_response(
                    credential=json.dumps(credential), expected_challenge=bytes(pending["challenge"]),
                    expected_rp_id=rp["rp_id"], expected_origin=rp["origins"], require_user_verification=True)
            except Exception as exc:
                raise ValueError("The authenticator response could not be verified.") from exc
            transports = ",".join(str(t) for t in (credential.get("response", {}).get("transports") or []))[:200]
            row = serialize(await conn.fetchrow("""
                INSERT INTO webauthn_credential (credential_id, user_id, public_key, sign_count, transports)
                VALUES ($1, $2, $3, $4, $5)
                RETURNING encode(credential_id, 'hex') AS id, transports, created_at
            """, verified.credential_id, user_id, verified.credential_public_key, verified.sign_count, transports or None))
            await write_audit(conn, actor, "user.passkey.add", f"user:{user_id}", None, {"credential": row["id"]})
    return row


async def list_passkeys(user: Dict[str, Any]) -> List[Dict[str, Any]]:
    async with pool().acquire() as conn:
        rows = await conn.fetch("""
            SELECT encode(credential_id, 'hex') AS id, transports, created_at, last_used_at
            FROM webauthn_credential WHERE user_id = $1 ORDER BY created_at
        """, uuid.UUID(user["id"]))
    return [serialize(r) for r in rows]


async def remove_passkey(actor: Principal, user: Dict[str, Any], credential_hex: str) -> bool:
    try:
        credential_id = bytes.fromhex(credential_hex)
    except ValueError:
        return False
    async with pool().acquire() as conn:
        async with conn.transaction():
            deleted = await conn.fetchval(
                "DELETE FROM webauthn_credential WHERE credential_id = $1 AND user_id = $2 RETURNING 1",
                credential_id, uuid.UUID(user["id"]))
            if deleted:
                await write_audit(conn, actor, "user.passkey.remove", f"user:{user['id']}", {"credential": credential_hex}, None)
    return bool(deleted)

