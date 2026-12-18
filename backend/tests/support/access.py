"""Helpers for the auth, call list and notify tests: keys, signed ALB tokens and a small app on the test database."""
import base64
import json
import os
import time
from contextlib import asynccontextmanager
from typing import Any, Dict, Optional

import jwt
from jwt.algorithms import ECAlgorithm
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from fastapi import Depends, FastAPI

from app.auth.guards import enforce_route_policy
from app.aws.envelope import EnvelopeCipher, LocalKeyWrapper
from app.db import connection

ACCESS_TABLES = ("audit_log, call_attempt, call_dispatch, phone_verification, call_contact, webauthn_challenge, "
                 "webauthn_credential, app_user")
ALB_ARN = "arn:aws:elasticloadbalancing:ap-south-1:123456789012:loadbalancer/app/niriksha-internal/50dc6c495c0c9188"
POOL_ID = "ap-south-1_TestPool1"
CLIENT_ID = "testclient123"


def _b64_padded(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode()


def local_cipher() -> EnvelopeCipher:
    return EnvelopeCipher(LocalKeyWrapper(base64.b64encode(os.urandom(32)).decode()))


class AlbSigner:
    """Plays the ALB (ES256 user claims) and Cognito (RS256 access tokens)."""

    def __init__(self, kid: str = "7c6e2d3a-1111-2222-3333-444455556666"):
        self.kid = kid
        self.ec_key = ec.generate_private_key(ec.SECP256R1())
        self.rsa_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    @property
    def public_pem(self) -> str:
        return self.ec_key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()

    def oidc_data(self, sub: str, signer: str = ALB_ARN, exp_offset: float = 60, extra: Optional[Dict[str, Any]] = None,
                  padded: bool = True) -> str:
        headers = {"kid": self.kid, "signer": signer, "iss": "https://cognito", "client": CLIENT_ID,
                   "exp": int(time.time() + exp_offset)}
        claims = {"sub": sub, "email": f"{sub}@example.test", "name": f"User {sub}", **(extra or {})}
        if not padded:
            return jwt.encode(claims, self.ec_key, algorithm="ES256", headers=headers)
        # The ALB pads each base64 segment and signs the padded text, as it is sent
        segments = [_b64_padded(json.dumps({"alg": "ES256", "typ": "JWT", **headers}).encode()),
                    _b64_padded(json.dumps(claims).encode())]
        signature = ECAlgorithm(ECAlgorithm.SHA256).sign(".".join(segments).encode(), self.ec_key)
        return ".".join([*segments, _b64_padded(signature)])

    def access_token(self, sub: str, groups, client_id: str = CLIENT_ID, token_use: str = "access") -> str:
        claims = {"sub": sub, "iss": f"https://cognito-idp.ap-south-1.amazonaws.com/{POOL_ID}", "client_id": client_id,
                  "token_use": token_use, "exp": int(time.time() + 600), "cognito:groups": groups}
        return jwt.encode(claims, self.rsa_key, algorithm="RS256", headers={"kid": "cognito-key"})


class FakeJwks:
    """Stands in for PyJWKClient: returns the Cognito signing key."""

    def __init__(self, signer: AlbSigner):
        self.signer = signer

    def get_signing_key_from_jwt(self, token: str):
        return type("Key", (), {"key": self.signer.rsa_key.public_key()})()


def access_app(*routers) -> FastAPI:
    """Only the routers under test, the route policy and a pool on the throwaway database."""

    @asynccontextmanager
    async def lifespan(app):
        assert await connection.init_db()
        async with connection.get_pool().acquire() as conn:
            await conn.execute(f"TRUNCATE {ACCESS_TABLES}, alerts, nodes RESTART IDENTITY CASCADE")
        yield
        await connection.close_db()

    app = FastAPI(lifespan=lifespan, dependencies=[Depends(enforce_route_policy)])
    for router in routers:
        app.include_router(router)
    return app


def body(response) -> Dict[str, Any]:
    return json.loads(response.content)
