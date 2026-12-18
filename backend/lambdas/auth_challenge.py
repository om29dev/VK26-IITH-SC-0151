"""
Cognito custom authentication: password (SRP) first, then a WebAuthn assertion
from the user's platform authenticator (Windows Hello, Touch ID, Android).

Three triggers, one module:
  define_handler  - SRP_A -> PASSWORD_VERIFIER -> CUSTOM_CHALLENGE -> tokens
  create_handler  - WebAuthn request options for the user's registered credentials
  verify_handler  - checks the signed assertion with py_webauthn

Credentials are registered through the API (webauthn_credential table).
"""
import binascii
import json
import logging
import os
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Protocol

from . import runtime
from webauthn import generate_authentication_options, options_to_json, verify_authentication_response
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.structs import AuthenticatorTransport, PublicKeyCredentialDescriptor, UserVerificationRequirement

logger = logging.getLogger("lambdas.auth")

MAX_BIOMETRIC_TRIES = 3
CHALLENGE_METADATA = "WEBAUTHN"


@dataclass
class StoredCredential:
    credential_id: bytes
    public_key: bytes
    sign_count: int
    transports: List[str]


class CredentialStore(Protocol):
    async def for_user(self, cognito_sub: str) -> List[StoredCredential]: ...

    async def record_use(self, credential_id: bytes, sign_count: int): ...


class PostgresCredentialStore:
    async def for_user(self, cognito_sub: str) -> List[StoredCredential]:
        await runtime.ensure_database()
        from app.db.connection import get_pool

        async with get_pool().acquire() as conn:
            rows = await conn.fetch("""
                SELECT c.credential_id, c.public_key, c.sign_count, c.transports
                FROM webauthn_credential c JOIN app_user u ON u.id = c.user_id
                WHERE u.cognito_sub = $1 AND NOT u.disabled
            """, cognito_sub)
        return [StoredCredential(bytes(r["credential_id"]), bytes(r["public_key"]), r["sign_count"],
                                 [t for t in (r["transports"] or "").split(",") if t]) for r in rows]

    async def record_use(self, credential_id: bytes, sign_count: int):
        from app.db.connection import get_pool

        async with get_pool().acquire() as conn:
            await conn.execute("""
                UPDATE webauthn_credential SET sign_count = $2, last_used_at = CURRENT_TIMESTAMP
                WHERE credential_id = $1
            """, credential_id, sign_count)


def _relying_party() -> Dict[str, Any]:
    return {"rp_id": os.environ["WEBAUTHN_RP_ID"],
            "origins": [o.strip() for o in os.environ["WEBAUTHN_ORIGIN"].split(",") if o.strip()]}


# ---- define ------------------------------------------------------------

def define(event: Dict[str, Any]) -> Dict[str, Any]:
    session = event["request"].get("session") or []
    response = event["response"]
    response.update(issueTokens=False, failAuthentication=False)
    names = [s.get("challengeName") for s in session]
    last = session[-1] if session else None

    if event["request"].get("userNotFound") or not last:
        response["failAuthentication"] = True
    elif names == ["SRP_A"]:
        response["challengeName"] = "PASSWORD_VERIFIER"
    elif last["challengeName"] == "PASSWORD_VERIFIER" and last.get("challengeResult") and names[:1] == ["SRP_A"]:
        response["challengeName"] = "CUSTOM_CHALLENGE"
    elif last["challengeName"] == "CUSTOM_CHALLENGE" and names[:2] == ["SRP_A", "PASSWORD_VERIFIER"]:
        if last.get("challengeResult"):
            response["issueTokens"] = True
        elif names.count("CUSTOM_CHALLENGE") < MAX_BIOMETRIC_TRIES:
            response["challengeName"] = "CUSTOM_CHALLENGE"
        else:
            response["failAuthentication"] = True
    else:
        # Never issue tokens without the password step first
        response["failAuthentication"] = True
    return event


def define_handler(event, context):
    return define(event)


# ---- create ------------------------------------------------------------

async def create(event: Dict[str, Any], store: CredentialStore, rp_id: str) -> Dict[str, Any]:
    response = event["response"]
    sub = event["request"]["userAttributes"]["sub"]
    credentials = await store.for_user(sub)
    allowed = []
    for c in credentials:
        transports = []
        for t in c.transports:
            try:
                transports.append(AuthenticatorTransport(t))
            except ValueError:
                continue
        allowed.append(PublicKeyCredentialDescriptor(id=c.credential_id, transports=transports or None))
    options = generate_authentication_options(rp_id=rp_id, allow_credentials=allowed,
                                              user_verification=UserVerificationRequirement.REQUIRED)
    response["publicChallengeParameters"] = {"options": options_to_json(options),
                                             "registered": "true" if credentials else "false"}
    response["privateChallengeParameters"] = {"challenge": bytes_to_base64url(options.challenge)}
    response["challengeMetadata"] = CHALLENGE_METADATA
    return event


def create_handler(event, context):
    rp = _relying_party()
    return runtime.run(lambda: create(event, PostgresCredentialStore(), rp["rp_id"]))


# ---- verify ------------------------------------------------------------

async def verify(event: Dict[str, Any], store: CredentialStore, rp_id: str, origins: List[str]) -> Dict[str, Any]:
    request, response = event["request"], event["response"]
    response["answerCorrect"] = False
    try:
        answer = json.loads(request["challengeAnswer"])
        raw_id = base64url_to_bytes(answer["rawId"] if "rawId" in answer else answer["id"])
        expected = base64url_to_bytes(request["privateChallengeParameters"]["challenge"])
    except (ValueError, KeyError, TypeError, binascii.Error):
        return event
    credentials = await store.for_user(request["userAttributes"]["sub"])
    match: Optional[StoredCredential] = next((c for c in credentials if c.credential_id == raw_id), None)
    if match is None:
        logger.info("Assertion for a credential this user does not own.")
        return event
    try:
        verified = verify_authentication_response(
            credential=answer, expected_challenge=expected, expected_rp_id=rp_id, expected_origin=origins,
            credential_public_key=match.public_key, credential_current_sign_count=match.sign_count,
            require_user_verification=True)
    except Exception as exc:
        logger.info(f"WebAuthn assertion refused: {type(exc).__name__}")
        return event
    await store.record_use(match.credential_id, verified.new_sign_count)
    response["answerCorrect"] = True
    return event


def verify_handler(event, context):
    rp = _relying_party()
    return runtime.run(lambda: verify(event, PostgresCredentialStore(), rp["rp_id"], rp["origins"]))
